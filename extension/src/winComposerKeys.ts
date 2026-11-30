import { spawn } from "child_process";

const SCRIPT = [
  "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false",
  "[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false",
  "Add-Type -AssemblyName System.Windows.Forms",
  "Add-Type -TypeDefinition @'",
  "using System;",
  "using System.Runtime.InteropServices;",
  "public static class ArmadaWin {",
  "  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
  "  [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd);",
  "  [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);",
  "}",
  "'@",
  "function Get-Hwnd([int]$start) {",
  "  $id = $start",
  "  for ($i = 0; $i -lt 8 -and $id -gt 0; $i++) {",
  "    try { $p = Get-Process -Id $id -ErrorAction Stop } catch { break }",
  "    if ($p.MainWindowHandle -ne [IntPtr]::Zero) { return $p.MainWindowHandle }",
  "    $row = Get-CimInstance Win32_Process -Filter \"ProcessId=$id\"",
  "    if (-not $row) { break }",
  "    $id = [int]$row.ParentProcessId",
  "  }",
  "  return [IntPtr]::Zero",
  "}",
  "$hwnd = Get-Hwnd ([int]$env:ARMADA_CURSOR_PID)",
  "[Console]::Out.WriteLine('READY')",
  "[Console]::Out.Flush()",
  "while ($true) {",
  "  $line = [Console]::In.ReadLine()",
  "  if ($null -eq $line -or $line -eq 'QUIT') { break }",
  "  if ($hwnd -eq [IntPtr]::Zero) { [Console]::Out.WriteLine('NOHWND'); [Console]::Out.Flush(); continue }",
  "  $fg = [ArmadaWin]::GetForegroundWindow()",
  "  if ($fg -ne $hwnd) {",
  "    [ArmadaWin]::ShowWindow($hwnd, 9) | Out-Null",
  "    [ArmadaWin]::SetForegroundWindow($hwnd) | Out-Null",
  "    Start-Sleep -Milliseconds 150",
  "    $fg = [ArmadaWin]::GetForegroundWindow()",
  "  }",
  "  if ($fg -ne $hwnd) { [Console]::Out.WriteLine('FOCUS'); [Console]::Out.Flush(); continue }",
  "  try {",
  "    if ($line -eq 'V') { [System.Windows.Forms.SendKeys]::SendWait('^v') }",
  "    elseif ($line -eq 'E') { [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') }",
  "    elseif ($line -eq 'ESC') { [System.Windows.Forms.SendKeys]::SendWait('{ESC}') }",
  "    elseif ($line -eq 'TAB') { [System.Windows.Forms.SendKeys]::SendWait('{TAB}') }",
  "    elseif ($line -eq 'STAB') { [System.Windows.Forms.SendKeys]::SendWait('+{TAB}') }",
  "    elseif ($line -match '^L([A-Z])$') { [System.Windows.Forms.SendKeys]::SendWait($Matches[1].ToLower()) }",
  "    else { [Console]::Out.WriteLine('BAD'); [Console]::Out.Flush(); continue }",
  "    [Console]::Out.WriteLine('OK')",
  "  } catch {",
  "    [Console]::Out.WriteLine('FAIL')",
  "  }",
  "  [Console]::Out.Flush()",
  "}",
].join("\n");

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
        waiter.reject(new Error("KEY_SEND_FAILED"));
      }, timeoutMs);
      waiters.push(waiter);
      pump();
    });
  }

  async function ready() {
    ensure();
    const line = await nextLine();
    if (line !== "READY") throw new Error("KEY_SEND_FAILED");
  }

  let opened = false;
  async function sendOnce(op: string): Promise<void> {
    if (!opened) {
      await ready();
      opened = true;
    }
    const pending = nextLine();
    ensure().stdin.write(`${op}\n`);
    const line = await pending;
    if (line !== "OK") throw new Error(line === "FOCUS" || line === "NOHWND" ? "FOCUS_LOST" : "KEY_SEND_FAILED");
  }

  return {
    paste: () => sendOnce("V"),
    enter: () => sendOnce("E"),
    key: (token) => sendOnce(token === "ENTER" ? "E" : /^[A-Z]$/.test(token) ? `L${token}` : token),
    close: async () => {
      if (!child) return;
      try { child.stdin.write("QUIT\n"); } catch { /* ignore */ }
      try { child.stdin.end(); } catch { /* ignore */ }
      try { child.kill(); } catch { /* ignore */ }
      child = null;
      failAll(new Error("KEY_SEND_FAILED"));
    },
  };
}
