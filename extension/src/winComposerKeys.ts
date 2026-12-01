import { spawn } from "child_process";

// SendInput 把按键放进系统输入队列，调用马上返回。
// SendKeys.SendWait 会装键盘钩子；目标窗口不收回钩子时一直堵住。8 秒后杀掉进程，钩子仍留在这次登录里，后面的续聊就时好时坏。
const SCRIPT = [
  "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false",
  "[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false",
  "Add-Type -TypeDefinition @'",
  "using System;",
  "using System.Runtime.InteropServices;",
  "public static class ArmadaWin {",
  "  const uint KeyUp = 0x0002;",
  "  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
  "  [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd);",
  "  [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);",
  "  [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);",
  "  [DllImport(\"user32.dll\")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);",
  "  [DllImport(\"kernel32.dll\")] public static extern uint GetCurrentThreadId();",
  "  [DllImport(\"user32.dll\", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] inputs, int cbSize);",
  "  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {",
  "    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;",
  "  }",
  "  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {",
  "    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;",
  "  }",
  "  [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT {",
  "    public uint uMsg; public ushort wParamL; public ushort wParamH;",
  "  }",
  "  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {",
  "    [FieldOffset(0)] public KEYBDINPUT ki;",
  "    [FieldOffset(0)] public MOUSEINPUT mi;",
  "    [FieldOffset(0)] public HARDWAREINPUT hi;",
  "  }",
  "  [StructLayout(LayoutKind.Sequential)] public struct INPUT {",
  "    public uint type; public INPUTUNION u;",
  "  }",
  "  static INPUT Key(ushort vk, bool up) {",
  "    INPUTUNION union = new INPUTUNION();",
  "    union.ki.wVk = vk;",
  "    union.ki.dwFlags = up ? KeyUp : 0;",
  "    INPUT input = new INPUT();",
  "    input.type = 1;",
  "    input.u = union;",
  "    return input;",
  "  }",
  "  static void ReleaseModifiers() {",
  "    INPUT[] up = new INPUT[] { Key(0x11, true), Key(0x10, true), Key(0x12, true) };",
  "    SendInput((uint)up.Length, up, Marshal.SizeOf(typeof(INPUT)));",
  "  }",
  "  static void Chord(ushort vk, bool ctrl, bool shift) {",
  "    ReleaseModifiers();",
  "    int n = 2 + (ctrl ? 2 : 0) + (shift ? 2 : 0);",
  "    INPUT[] keys = new INPUT[n];",
  "    int i = 0;",
  "    if (ctrl) keys[i++] = Key(0x11, false);",
  "    if (shift) keys[i++] = Key(0x10, false);",
  "    keys[i++] = Key(vk, false);",
  "    keys[i++] = Key(vk, true);",
  "    if (shift) keys[i++] = Key(0x10, true);",
  "    if (ctrl) keys[i++] = Key(0x11, true);",
  "    uint sent = SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(INPUT)));",
  "    ReleaseModifiers();",
  "    if (sent != (uint)keys.Length) throw new InvalidOperationException(\"SEND\");",
  "  }",
  "  public static bool IsForeground(IntPtr hwnd) {",
  "    return hwnd != IntPtr.Zero && GetForegroundWindow() == hwnd;",
  "  }",
  "  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]",
  "  public struct PROCESSENTRY32 {",
  "    public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID;",
  "    public uint th32ModuleID; public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase; public uint dwFlags;",
  "    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;",
  "  }",
  "  [DllImport(\"kernel32.dll\", SetLastError = true)] public static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true, CharSet = CharSet.Auto)] public static extern bool Process32First(IntPtr snap, ref PROCESSENTRY32 pe);",
  "  [DllImport(\"kernel32.dll\", SetLastError = true, CharSet = CharSet.Auto)] public static extern bool Process32Next(IntPtr snap, ref PROCESSENTRY32 pe);",
  "  [DllImport(\"kernel32.dll\")] public static extern bool CloseHandle(IntPtr h);",
  "  public static int ParentPid(int pid) {",
  "    IntPtr snap = CreateToolhelp32Snapshot(2, 0);",
  "    if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return 0;",
  "    try {",
  "      PROCESSENTRY32 pe = new PROCESSENTRY32();",
  "      pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));",
  "      if (!Process32First(snap, ref pe)) return 0;",
  "      do {",
  "        if (pe.th32ProcessID == (uint)pid) return unchecked((int)pe.th32ParentProcessID);",
  "      } while (Process32Next(snap, ref pe));",
  "      return 0;",
  "    } finally { CloseHandle(snap); }",
  "  }",
  "  public static bool Focus(IntPtr hwnd) {",
  "    if (hwnd == IntPtr.Zero) return false;",
  "    IntPtr fg = GetForegroundWindow();",
  "    if (fg == hwnd) return true;",
  "    uint unused;",
  "    uint fgThread = GetWindowThreadProcessId(fg, out unused);",
  "    uint me = GetCurrentThreadId();",
  "    bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);",
  "    ShowWindow(hwnd, 9);",
  "    SetForegroundWindow(hwnd);",
  "    if (attached) AttachThreadInput(me, fgThread, false);",
  "    System.Threading.Thread.Sleep(80);",
  "    return GetForegroundWindow() == hwnd;",
  "  }",
  "  public static void SendToken(string token) {",
  "    if (token == \"V\") { Chord(0x56, true, false); return; }",
  "    if (token == \"E\") { Chord(0x0D, false, false); return; }",
  "    if (token == \"ESC\") { Chord(0x1B, false, false); return; }",
  "    if (token == \"TAB\") { Chord(0x09, false, false); return; }",
  "    if (token == \"STAB\") { Chord(0x09, false, true); return; }",
  "    if (token != null && token.Length == 2 && token[0] == 'L' && token[1] >= 'A' && token[1] <= 'Z') {",
  "      Chord((ushort)token[1], false, false);",
  "      return;",
  "    }",
  "    throw new InvalidOperationException(\"BAD\");",
  "  }",
  "}",
  "'@",
  "function Get-Hwnd([int]$start) {",
  "  $id = $start",
  "  for ($i = 0; $i -lt 8 -and $id -gt 0; $i++) {",
  "    try { $p = Get-Process -Id $id -ErrorAction Stop } catch { break }",
  "    if ($p.MainWindowHandle -ne [IntPtr]::Zero) { return $p.MainWindowHandle }",
  "    $next = [ArmadaWin]::ParentPid($id)",
  "    if ($next -eq $id) { break }",
  "    $id = $next",
  "  }",
  "  return [IntPtr]::Zero",
  "}",
  "$hwnd = Get-Hwnd ([int]$env:ARMADA_CURSOR_PID)",
  "[Console]::Out.WriteLine('READY')",
  "[Console]::Out.Flush()",
  "while ($true) {",
  "  $line = [Console]::In.ReadLine()",
  "  if ($null -eq $line -or $line -eq 'QUIT') { break }",
  "  if ($line -eq 'F') {",
  "    if ($hwnd -eq [IntPtr]::Zero) { [Console]::Out.WriteLine('NOHWND') }",
  "    elseif (-not [ArmadaWin]::Focus($hwnd)) { [Console]::Out.WriteLine('FOCUS') }",
  "    else { [Console]::Out.WriteLine('OK') }",
  "    [Console]::Out.Flush()",
  "    continue",
  "  }",
  "  if ($hwnd -eq [IntPtr]::Zero) { [Console]::Out.WriteLine('NOHWND'); [Console]::Out.Flush(); continue }",
  "  if (-not [ArmadaWin]::IsForeground($hwnd)) { [Console]::Out.WriteLine('FOCUS'); [Console]::Out.Flush(); continue }",
  "  $known = $line -eq 'V' -or $line -eq 'E' -or $line -eq 'ESC' -or $line -eq 'TAB' -or $line -eq 'STAB' -or $line -match '^L[A-Z]$'",
  "  if (-not $known) { [Console]::Out.WriteLine('BAD'); [Console]::Out.Flush(); continue }",
  "  try {",
  "    [ArmadaWin]::SendToken($line)",
  "    [Console]::Out.WriteLine('OK')",
  "  } catch {",
  "    [Console]::Out.WriteLine('FAIL')",
  "  }",
  "  [Console]::Out.Flush()",
  "}",
].join("\n");

export function winKeyProgram(): string {
  return SCRIPT;
}

export type WinKeyChild = {
  stdin: { write(s: string): unknown; end(): void };
  stdout: { on(ev: string, cb: (chunk: Buffer) => void): void };
  kill(): void;
};

export type WinKeyDeps = {
  pid?: number;
  timeoutMs?: number;
  spawn: (cmd: string, args: string[], env: NodeJS.ProcessEnv) => WinKeyChild;
};

export type AskKey = "ENTER" | "ESC" | "TAB" | "STAB" | "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M" | "N" | "O" | "P" | "Q" | "R" | "S" | "T" | "U" | "V" | "W" | "X" | "Y" | "Z";

export type WinKeySender = {
  /** 拉起 Cursor 窗口。按键本身不再抢前台，避免把输入焦点从 Composer 打回编辑器。 */
  focusWindow(): Promise<void>;
  /** 提前完成 PowerShell 启动。续聊不再把编译和找窗口算进第一次按键的 8 秒。 */
  warm(): Promise<void>;
  paste(): Promise<void>;
  enter(): Promise<void>;
  key(token: AskKey): Promise<void>;
  close(): Promise<void>;
};

function takeLine(buf: string): { line: string; rest: string } | null {
  const i = buf.indexOf("\n");
  if (i < 0) return null;
  return { line: buf.slice(0, i).replace(/\r$/, "").trim(), rest: buf.slice(i + 1) };
}

export function createWinKeySender(over: Partial<WinKeyDeps> = {}): WinKeySender {
  const timeoutMs = over.timeoutMs ?? 8_000;
  const pid = over.pid ?? process.ppid;
  const spawnChild = over.spawn ?? ((cmd, args, env) => spawn(cmd, args, {
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
    env,
  }) as WinKeyChild);

  let child: WinKeyChild | null = null;
  let acc = "";
  const waiters: Array<{ resolve: (line: string) => void; reject: (e: Error) => void }> = [];

  function failAll(e: Error) {
    const pending = waiters.splice(0);
    for (const w of pending) w.reject(e);
  }

  function pump() {
    while (waiters.length > 0) {
      const next = takeLine(acc);
      if (!next) break;
      acc = next.rest;
      if (!next.line) continue;
      waiters.shift()!.resolve(next.line);
    }
  }

  function onStdout(chunk: Buffer) {
    acc += chunk.toString("utf8");
    pump();
  }

  let opened = false;

  function ensure(): WinKeyChild {
    if (child) return child;
    const env = { ...process.env, ARMADA_CURSOR_PID: String(pid) };
    child = spawnChild("powershell.exe", ["-NoProfile", "-STA", "-Command", SCRIPT], env);
    child.stdout.on("data", onStdout);
    return child;
  }

  function nextLine(): Promise<string> {
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (line: string) => { clearTimeout(t); resolve(line); },
        reject: (e: Error) => { clearTimeout(t); reject(e); },
      };
      const t = setTimeout(() => {
        const i = waiters.indexOf(waiter);
        if (i >= 0) waiters.splice(i, 1);
        try { child?.kill(); } catch { /* ignore */ }
        child = null;
        acc = "";
        opened = false;
        waiter.reject(new Error("KEY_SEND_FAILED"));
      }, timeoutMs);
      waiters.push(waiter);
      pump();
    });
  }

  let opening: Promise<void> | null = null;
  async function ready() {
    if (opened && child) return;
    if (!opening) {
      opening = (async () => {
        opened = false;
        ensure();
        const line = await nextLine();
        if (line !== "READY") throw new Error("KEY_SEND_FAILED");
        opened = true;
      })().finally(() => { opening = null; });
    }
    await opening;
  }

  let chain: Promise<void> = Promise.resolve();
  function enqueue(op: string | null): Promise<void> {
    const run = chain.then(async () => {
      await ready();
      if (op == null) return;
      const pending = nextLine();
      ensure().stdin.write(`${op}\n`);
      const line = await pending;
      if (line !== "OK") throw new Error(line === "FOCUS" || line === "NOHWND" ? "FOCUS_LOST" : "KEY_SEND_FAILED");
    });
    chain = run.then(() => {}, () => {});
    return run;
  }

  return {
    focusWindow: () => enqueue("F"),
    warm: () => enqueue(null),
    paste: () => enqueue("V"),
    enter: () => enqueue("E"),
    key: (token) => enqueue(token === "ENTER" ? "E" : /^[A-Z]$/.test(token) ? `L${token}` : token),
    close: async () => {
      opened = false;
      opening = null;
      if (!child) {
        failAll(new Error("KEY_SEND_FAILED"));
        return;
      }
      try { child.stdin.write("QUIT\n"); } catch { /* ignore */ }
      try { child.stdin.end(); } catch { /* ignore */ }
      try { child.kill(); } catch { /* ignore */ }
      child = null;
      failAll(new Error("KEY_SEND_FAILED"));
    },
  };
}
