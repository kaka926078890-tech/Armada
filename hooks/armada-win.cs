// Resident Windows helper for Armada: focus, SendInput, and clipboard images.
// One process per Cursor window. Assemblies load before READY so a send does
// not pay for a cold start. Compile with the .NET Framework csc:
//   csc /nologo /r:System.Windows.Forms.dll /r:System.Drawing.dll /out:armada-win.exe armada-win.cs
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class ArmadaWinMain
{
    const uint KeyUp = 0x0002;
    const uint KeyEventUnicode = 0x0004;

    const uint GaRoot = 2;
    const byte VkMenu = 0x12;

    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll")]
    static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")]
    static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] inputs, int cbSize);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    static extern bool Process32First(IntPtr snap, ref PROCESSENTRY32 pe);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    static extern bool Process32Next(IntPtr snap, ref PROCESSENTRY32 pe);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr h);

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct HARDWAREINPUT
    {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [StructLayout(LayoutKind.Explicit)]
    struct INPUTUNION
    {
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT
    {
        public uint type;
        public INPUTUNION u;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    struct PROCESSENTRY32
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    static INPUT Key(ushort vk, bool up)
    {
        INPUTUNION union = new INPUTUNION();
        union.ki.wVk = vk;
        union.ki.dwFlags = up ? KeyUp : 0;
        INPUT input = new INPUT();
        input.type = 1;
        input.u = union;
        return input;
    }

    static void ReleaseModifiers()
    {
        INPUT[] up = new INPUT[] { Key(0x11, true), Key(0x10, true), Key(0x12, true) };
        SendInput((uint)up.Length, up, Marshal.SizeOf(typeof(INPUT)));
    }

    static void Chord(ushort vk, bool ctrl, bool shift)
    {
        ReleaseModifiers();
        int n = 2 + (ctrl ? 2 : 0) + (shift ? 2 : 0);
        INPUT[] keys = new INPUT[n];
        int i = 0;
        if (ctrl) keys[i++] = Key(0x11, false);
        if (shift) keys[i++] = Key(0x10, false);
        keys[i++] = Key(vk, false);
        keys[i++] = Key(vk, true);
        if (shift) keys[i++] = Key(0x10, true);
        if (ctrl) keys[i++] = Key(0x11, true);
        uint sent = SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(INPUT)));
        ReleaseModifiers();
        if (sent != (uint)keys.Length) throw new InvalidOperationException("SEND");
    }

    // A Chromium page child is the foreground hwnd while this frame is the visible Cursor window.
    static bool IsCursorWindow(IntPtr fg, IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || fg == IntPtr.Zero) return false;
        if (fg == hwnd) return true;
        return GetAncestor(fg, GaRoot) == hwnd;
    }

    static bool IsForeground(IntPtr hwnd)
    {
        return IsCursorWindow(GetForegroundWindow(), hwnd);
    }

    static int ParentPid(int pid)
    {
        IntPtr snap = CreateToolhelp32Snapshot(2, 0);
        if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return 0;
        try
        {
            PROCESSENTRY32 pe = new PROCESSENTRY32();
            pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
            if (!Process32First(snap, ref pe)) return 0;
            do
            {
                if (pe.th32ProcessID == (uint)pid) return unchecked((int)pe.th32ParentProcessID);
            } while (Process32Next(snap, ref pe));
            return 0;
        }
        finally { CloseHandle(snap); }
    }

    static void MenuKey(bool up)
    {
        keybd_event(VkMenu, 0, up ? KeyUp : 0, UIntPtr.Zero);
    }

    static bool Focus(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) return false;
        if (IsForeground(hwnd)) return true;
        IntPtr fg = GetForegroundWindow();
        uint unused;
        uint fgThread = GetWindowThreadProcessId(fg, out unused);
        uint me = GetCurrentThreadId();
        bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
        bool altDown = false;
        try
        {
            ShowWindow(hwnd, 9);
            BringWindowToTop(hwnd);
            // SetForegroundWindow from this helper is ignored while another process owns the lock.
            // 18:36:23 and 18:36:38 both waited 1s and still returned FOCUS; the next try succeeded.
            // Alt marks this thread as having input, then SwitchToThisWindow may take the foreground.
            MenuKey(false);
            altDown = true;
            SetForegroundWindow(hwnd);
            SwitchToThisWindow(hwnd, true);
            MenuKey(true);
            altDown = false;
            // Stay on the foreground thread until the switch is visible.
            for (int i = 0; i < 20; i++)
            {
                Thread.Sleep(100);
                if (IsForeground(hwnd)) return true;
            }
            return false;
        }
        finally
        {
            if (altDown) MenuKey(true);
            if (attached) AttachThreadInput(me, fgThread, false);
        }
    }

    static void SendToken(string token)
    {
        if (token == "V") { Chord(0x56, true, false); return; }
        if (token == "SA") { Chord(0x41, true, false); return; }
        if (token == "DEL") { Chord(0x08, false, false); return; }
        if (token == "E") { Chord(0x0D, false, false); return; }
        if (token == "ESC") { Chord(0x1B, false, false); return; }
        if (token == "TAB") { Chord(0x09, false, false); return; }
        if (token == "STAB") { Chord(0x09, false, true); return; }
        if (token != null && token.Length == 2 && token[0] == 'L' && token[1] >= 'A' && token[1] <= 'Z')
        {
            Chord((ushort)token[1], false, false);
            return;
        }
        throw new InvalidOperationException("BAD");
    }

    static bool MentionChar(char ch)
    {
        if (ch >= 'a' && ch <= 'z') return true;
        if (ch >= 'A' && ch <= 'Z') return true;
        if (ch >= '0' && ch <= '9') return true;
        if (ch >= '\u4e00' && ch <= '\u9fff') return true;
        return ch == '@' || ch == '.' || ch == '_' || ch == '-' || ch == ' ';
    }

    // KEYEVENTF_UNICODE types one character. wVk stays 0. No newline, so this cannot press Enter.
    static void TypeMention(string text)
    {
        if (text.Length == 0 || text.Length > 220) throw new InvalidOperationException("BAD");
        foreach (char ch in text)
        {
            if (!MentionChar(ch)) throw new InvalidOperationException("BAD");
            INPUTUNION downUnion = new INPUTUNION();
            downUnion.ki.wScan = ch;
            downUnion.ki.dwFlags = KeyEventUnicode;
            INPUT down = new INPUT();
            down.type = 1;
            down.u = downUnion;
            INPUTUNION upUnion = new INPUTUNION();
            upUnion.ki.wScan = ch;
            upUnion.ki.dwFlags = KeyEventUnicode | KeyUp;
            INPUT up = new INPUT();
            up.type = 1;
            up.u = upUnion;
            INPUT[] keys = new INPUT[] { down, up };
            uint sent = SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(INPUT)));
            if (sent != (uint)keys.Length) throw new InvalidOperationException("SEND");
        }
    }

    static int cursorPid;
    static StringBuilder listBuf = new StringBuilder();

    static bool CollectWindow(IntPtr hwnd, IntPtr lParam)
    {
        uint wpid;
        GetWindowThreadProcessId(hwnd, out wpid);
        if (cursorPid == 0 || (int)wpid != cursorPid) return true;
        if (!IsWindowVisible(hwnd) && !IsIconic(hwnd)) return true;
        StringBuilder title = new StringBuilder(1024);
        GetWindowText(hwnd, title, title.Capacity);
        string text = title.ToString().Replace("\t", " ").Replace("\r", " ").Replace("\n", " ").Trim();
        if (text.Length == 0) return true;
        if (listBuf.Length > 0) listBuf.Append('\t');
        listBuf.Append(hwnd.ToInt64().ToString());
        listBuf.Append('\t');
        listBuf.Append(text);
        return true;
    }

    static IntPtr FindHwnd(int start)
    {
        int id = start;
        for (int i = 0; i < 8 && id > 0; i++)
        {
            try
            {
                System.Diagnostics.Process p = System.Diagnostics.Process.GetProcessById(id);
                if (p.MainWindowHandle != IntPtr.Zero)
                {
                    cursorPid = id;
                    return p.MainWindowHandle;
                }
            }
            catch { break; }
            int next = ParentPid(id);
            if (next == id) break;
            id = next;
        }
        return IntPtr.Zero;
    }

    static bool Known(string line)
    {
        if (line == "V" || line == "SA" || line == "DEL" || line == "E" || line == "ESC" || line == "TAB" || line == "STAB") return true;
        return line.Length == 2 && line[0] == 'L' && line[1] >= 'A' && line[1] <= 'Z';
    }

    static void Say(string line)
    {
        Console.Out.WriteLine(line);
        Console.Out.Flush();
    }

    static void SetClipboardImage(string path)
    {
        using (Image image = Image.FromFile(path))
        {
            Clipboard.SetImage(image);
        }
    }

    [STAThread]
    static int Main()
    {
        Console.InputEncoding = new System.Text.UTF8Encoding(false);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        // Load WinForms and Drawing before READY. A later image paste must not
        // pay for this inside the 15s clipboard budget.
        string forms = typeof(Clipboard).Assembly.FullName;
        string drawing = typeof(Bitmap).Assembly.FullName;
        if (forms == null || drawing == null) return 1;

        int pid = 0;
        string raw = Environment.GetEnvironmentVariable("ARMADA_CURSOR_PID");
        if (!string.IsNullOrEmpty(raw)) int.TryParse(raw, out pid);
        IntPtr hwnd = FindHwnd(pid);
        Say("READY");

        while (true)
        {
            string line = Console.In.ReadLine();
            if (line == null || line == "QUIT") break;
            if (line.Length == 0) continue;
            if (line.StartsWith("IMG\t"))
            {
                try
                {
                    SetClipboardImage(line.Substring(4));
                    Say("OK");
                }
                catch { Say("FAIL"); }
                continue;
            }
            if (line == "LIST")
            {
                if (cursorPid == 0) hwnd = FindHwnd(pid);
                listBuf.Length = 0;
                EnumWindows(CollectWindow, IntPtr.Zero);
                if (listBuf.Length == 0) Say("NOHWND");
                else Say("OK\t" + listBuf.ToString());
                continue;
            }
            if (line == "F" || (line.StartsWith("F\t") && line.Length > 2))
            {
                IntPtr target = hwnd;
                if (line.StartsWith("F\t"))
                {
                    long n;
                    if (!long.TryParse(line.Substring(2), out n) || n == 0) { Say("NOHWND"); continue; }
                    target = new IntPtr(n);
                    uint wpid;
                    GetWindowThreadProcessId(target, out wpid);
                    if (cursorPid == 0 || (int)wpid != cursorPid) { Say("NOHWND"); continue; }
                }
                else
                {
                    IntPtr again = FindHwnd(pid);
                    if (again != IntPtr.Zero) target = again;
                }
                if (target == IntPtr.Zero) Say("NOHWND");
                else if (!Focus(target)) Say("FOCUS");
                else { hwnd = target; Say("OK"); }
                continue;
            }
            if (line.StartsWith("TEXT\t"))
            {
                if (hwnd == IntPtr.Zero) { Say("NOHWND"); continue; }
                if (!IsForeground(hwnd)) { Say("FOCUS"); continue; }
                try
                {
                    TypeMention(line.Substring(5));
                    Say("OK");
                }
                catch { Say("BAD"); }
                continue;
            }
            if (hwnd == IntPtr.Zero) { Say("NOHWND"); continue; }
            if (!IsForeground(hwnd)) { Say("FOCUS"); continue; }
            if (!Known(line)) { Say("BAD"); continue; }
            try
            {
                SendToken(line);
                Say("OK");
            }
            catch { Say("FAIL"); }
        }
        return 0;
    }
}
