# PC/SC (winscard.dll) bridge for write-tag.ts.
# One command per line on stdin, one reply per line on stdout:
#   LIST                -> OK <reader1>|<reader2>...   (or OK with nothing)
#   WAIT <reader> <ms>  -> OK <ATR hex> | TIMEOUT      (waits until a card is on the reader, then connects)
#   TX <hex>            -> OK <response hex>           (sends an APDU to the connected card)
#   GONE <reader> <ms>  -> OK | TIMEOUT                (waits until the card is removed)
#   QUIT
# Errors: ERR <hex code> <text>
# Keep this file ASCII only (Windows PowerShell 5.1 reads scripts as ANSI).

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PcscBridge {
    [DllImport("winscard.dll")]
    static extern int SCardEstablishContext(int scope, IntPtr r1, IntPtr r2, out IntPtr ctx);
    [DllImport("winscard.dll", CharSet = CharSet.Unicode, EntryPoint = "SCardListReadersW")]
    static extern int SCardListReaders(IntPtr ctx, string groups, char[] readers, ref int len);
    [DllImport("winscard.dll", CharSet = CharSet.Unicode, EntryPoint = "SCardConnectW")]
    static extern int SCardConnect(IntPtr ctx, string reader, int share, int protocols, out IntPtr card, out int proto);
    [DllImport("winscard.dll")]
    static extern int SCardDisconnect(IntPtr card, int disposition);
    [DllImport("winscard.dll")]
    static extern int SCardTransmit(IntPtr card, ref IoRequest sendPci, byte[] send, int sendLen, IntPtr recvPci, byte[] recv, ref int recvLen);
    [DllImport("winscard.dll", CharSet = CharSet.Unicode, EntryPoint = "SCardStatusW")]
    static extern int SCardStatus(IntPtr card, char[] reader, ref int readerLen, out int state, out int proto, byte[] atr, ref int atrLen);

    [StructLayout(LayoutKind.Sequential)]
    public struct IoRequest { public int Protocol; public int PciLength; }

    static IntPtr ctx = IntPtr.Zero;
    static IntPtr card = IntPtr.Zero;
    static int proto = 0;

    const int SCOPE_USER = 0;
    const int SHARE_SHARED = 2;
    const int PROTO_T0_T1 = 3;
    const int LEAVE_CARD = 0;

    static void EnsureContext() {
        if (ctx != IntPtr.Zero) return;
        int rc = SCardEstablishContext(SCOPE_USER, IntPtr.Zero, IntPtr.Zero, out ctx);
        if (rc != 0) throw new Exception(Code(rc) + " SCardEstablishContext");
    }

    static string Code(int rc) { return ((uint)rc).ToString("X8"); }

    public static string List() {
        EnsureContext();
        int len = 0;
        int rc = SCardListReaders(ctx, null, null, ref len);
        if ((uint)rc == 0x8010002E) return "OK "; // SCARD_E_NO_READERS_AVAILABLE
        if (rc != 0) return "ERR " + Code(rc) + " list";
        char[] buf = new char[len];
        rc = SCardListReaders(ctx, null, buf, ref len);
        if (rc != 0) return "ERR " + Code(rc) + " list";
        string[] names = new string(buf).Split(new char[] { '\0' }, StringSplitOptions.RemoveEmptyEntries);
        return "OK " + string.Join("|", names);
    }

    static void Disconnect() {
        if (card != IntPtr.Zero) { SCardDisconnect(card, LEAVE_CARD); card = IntPtr.Zero; }
    }

    public static string Wait(string reader, int ms) {
        EnsureContext();
        Disconnect();
        DateTime until = DateTime.Now.AddMilliseconds(ms);
        while (true) {
            IntPtr h; int p;
            int rc = SCardConnect(ctx, reader, SHARE_SHARED, PROTO_T0_T1, out h, out p);
            if (rc == 0) {
                card = h; proto = p;
                char[] name = new char[256]; int nameLen = 256; int st; int pr;
                byte[] atr = new byte[64]; int atrLen = 64;
                SCardStatus(card, name, ref nameLen, out st, out pr, atr, ref atrLen);
                return "OK " + Hex(atr, atrLen);
            }
            uint u = (uint)rc;
            // NO_SMARTCARD / REMOVED_CARD / UNRESPONSIVE_CARD / UNPOWERED_CARD: keep waiting
            bool waiting = u == 0x8010000C || u == 0x80100069 || u == 0x80100066 || u == 0x80100067;
            if (!waiting) return "ERR " + Code(rc) + " connect";
            if (DateTime.Now > until) return "TIMEOUT";
            Thread.Sleep(250);
        }
    }

    public static string Gone(string reader, int ms) {
        EnsureContext();
        Disconnect();
        DateTime until = DateTime.Now.AddMilliseconds(ms);
        while (true) {
            IntPtr h; int p;
            int rc = SCardConnect(ctx, reader, SHARE_SHARED, PROTO_T0_T1, out h, out p);
            if (rc != 0) return "OK";
            SCardDisconnect(h, LEAVE_CARD);
            if (DateTime.Now > until) return "TIMEOUT";
            Thread.Sleep(250);
        }
    }

    public static string Tx(string hex) {
        if (card == IntPtr.Zero) return "ERR 00000000 no card";
        byte[] send = FromHex(hex);
        byte[] recv = new byte[1024];
        int recvLen = recv.Length;
        IoRequest pci = new IoRequest();
        pci.Protocol = proto;
        pci.PciLength = 8;
        int rc = SCardTransmit(card, ref pci, send, send.Length, IntPtr.Zero, recv, ref recvLen);
        if (rc != 0) return "ERR " + Code(rc) + " transmit";
        return "OK " + Hex(recv, recvLen);
    }

    static string Hex(byte[] b, int len) {
        StringBuilder sb = new StringBuilder(len * 2);
        for (int i = 0; i < len; i++) sb.Append(b[i].ToString("X2"));
        return sb.ToString();
    }

    static byte[] FromHex(string s) {
        byte[] b = new byte[s.Length / 2];
        for (int i = 0; i < b.Length; i++) b[i] = Convert.ToByte(s.Substring(i * 2, 2), 16);
        return b;
    }
}
"@

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line -eq '') { continue }
    $parts = $line.Split(' ')
    $cmd = $parts[0]
    try {
        switch ($cmd) {
            'LIST' { $out = [PcscBridge]::List() }
            'WAIT' {
                $ms = [int]$parts[$parts.Length - 1]
                $reader = ($parts[1..($parts.Length - 2)] -join ' ')
                $out = [PcscBridge]::Wait($reader, $ms)
            }
            'GONE' {
                $ms = [int]$parts[$parts.Length - 1]
                $reader = ($parts[1..($parts.Length - 2)] -join ' ')
                $out = [PcscBridge]::Gone($reader, $ms)
            }
            'TX' { $out = [PcscBridge]::Tx($parts[1]) }
            'QUIT' { break }
            default { $out = 'ERR 00000000 unknown command' }
        }
    } catch {
        $out = 'ERR 00000000 ' + ($_.Exception.Message -replace '[\r\n]', ' ')
    }
    if ($cmd -eq 'QUIT') { break }
    [Console]::Out.WriteLine($out)
    [Console]::Out.Flush()
}
