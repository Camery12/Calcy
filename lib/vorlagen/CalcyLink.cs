// CalcyLink 1: verbindet die Mods zweier Spiele, die Calcy zusammen gestartet hat.
// Eine Datei, keine Abhängigkeiten. Läuft in Mono, .NET Framework und .NET (BepInEx 5 und 6, MelonLoader), nur 64 Bit Windows.
// Alles bleibt auf diesem PC. Aufbau des Speichers für andere Sprachen: siehe LIESMICH.md.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed class CalcyLink : IDisposable
{
    const int Region = 0x80000, Slots = 64, SlotSize = 2048, SlotStart = 64, MaxFloats = 500;
    const int EventStart = SlotStart + Slots * SlotSize, Events = 256, EventSize = 1024, Magic = 0x434C4E4B;
    const long Silent = 1500;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateFileMappingW(IntPtr file, IntPtr sec, uint protect, uint hi, uint lo, string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr OpenFileMappingW(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr MapViewOfFile(IntPtr map, uint access, uint hi, uint lo, UIntPtr size);
    [DllImport("kernel32.dll")] static extern bool UnmapViewOfFile(IntPtr p);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    /// <summary>0 ist das Hauptspiel, 1 bis 3 sind die Gastspiele in der Reihenfolge aus package_mod.</summary>
    public readonly int Index;
    readonly string name, stateFile, inputFile;
    readonly IntPtr map, mem;
    readonly object gate = new object();
    readonly Dictionary<string, int> mine = new Dictionary<string, int>();
    readonly Dictionary<string, long> sent = new Dictionary<string, long>();
    readonly Dictionary<string, Got> got = new Dictionary<string, Got>();
    readonly Dictionary<string, string> said = new Dictionary<string, string>();
    readonly Dictionary<string, Move> moves = new Dictionary<string, Move>();
    readonly Dictionary<string, Blob> blobs = new Dictionary<string, Blob>();
    readonly int[] cursor = new int[4], eventsGot = new int[4];
    int eventsSent; long nextState, ticks, inputAt; bool closed;

    class Got { public int Slot = -1; public long Time, Count; }
    class Move { public long Start; public int Ms; public float[][] Points; }
    class Blob { public IntPtr Map, Mem; public int Cap; }

    CalcyLink(string name, int index)
    {
        this.name = name; Index = index;
        stateFile = Environment.GetEnvironmentVariable("CALCY_STATE"); inputFile = Environment.GetEnvironmentVariable("CALCY_INPUT");
        map = CreateFileMappingW(new IntPtr(-1), IntPtr.Zero, 4, 0, Region * 4, "Local\\" + name);
        if (map == IntPtr.Zero) throw new IOException("CalcyLink: Speicher nicht angelegt, Fehler " + Marshal.GetLastWin32Error());
        mem = MapViewOfFile(map, 6, 0, 0, UIntPtr.Zero);
        if (mem == IntPtr.Zero) { CloseHandle(map); throw new IOException("CalcyLink: Speicher nicht lesbar"); }
        Marshal.WriteInt32(At(Index, 0), Magic); Marshal.WriteInt32(At(Index, 4), 1);
    }

    /// <summary>Beim Start des Mods einmal aufrufen. Liefert null, wenn das Spiel nicht über Calcy gestartet wurde.</summary>
    public static CalcyLink Open()
    {
        string n = Environment.GetEnvironmentVariable("CALCY_LINK"), i = Environment.GetEnvironmentVariable("CALCY_INDEX"); int index;
        if (string.IsNullOrEmpty(n) || !int.TryParse(i, out index) || index < 0 || index > 3) return null;
        return new CalcyLink(n, index);
    }

    IntPtr At(int region, int offset) { return new IntPtr(mem.ToInt64() + (long)region * Region + offset); }
    static long Now() { return (DateTime.UtcNow.Ticks - 621355968000000000L) / 10000L; }

    /// <summary>Jedes Bild einmal aufrufen, auf dem Hauptfaden des Spiels (Update). Daran merken die andere Seite und Calcy, dass das Spiel lebt.</summary>
    public void Tick()
    {
        if (closed) return;
        long now = Now(); ticks++;
        Marshal.WriteInt64(At(Index, 8), now);
        lock (gate)
        {
            List<string> over = null;
            foreach (KeyValuePair<string, Move> m in moves)
            {
                float t = (now - m.Value.Start) / (float)m.Value.Ms;
                Write(m.Key, Along(m.Value.Points, Math.Min(1f, Math.Max(0f, t))));
                if (t >= 1f) (over ?? (over = new List<string>())).Add(m.Key);
            }
            if (over != null) foreach (string k in over) moves.Remove(k);
        }
        if (now < nextState) return;
        nextState = now + 250;
        try { ReadInput(now); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        try { WriteState(now); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    /// <summary>Lebt das andere Spiel und verbindet es sich? Wenn nicht: alles vom anderen Spiel ausblenden und normal weiterlaufen.</summary>
    public bool Alive(int peer) { return peer >= 0 && peer < 4 && peer != Index && Marshal.ReadInt32(At(peer, 0)) == Magic && Now() - Marshal.ReadInt64(At(peer, 8)) < Silent; }

    /// <summary>Neuester Stand eines Werts, zum Beispiel Set("hand.r", px, py, pz, qx, qy, qz, qw). Höchstens 64 Namen mit je 500 Zahlen.</summary>
    public void Set(string key, params float[] v)
    {
        lock (gate) { if (!closed && !moves.ContainsKey(key)) Write(key, v); }
    }
    void Write(string key, float[] v)
    {
        if (v.Length > MaxFloats) throw new ArgumentException("CalcyLink: höchstens 500 Zahlen je Name, für mehr PutBlob nehmen");
        int s;
        if (!mine.TryGetValue(key, out s))
        {
            byte[] b = Encoding.ASCII.GetBytes(key);
            if (b.Length == 0 || b.Length > 31 || mine.Count >= Slots) throw new ArgumentException("CalcyLink: Name zu lang oder zu viele Namen: " + key);
            s = mine.Count; byte[] full = new byte[32]; b.CopyTo(full, 0); Marshal.Copy(full, 0, At(Index, SlotStart + s * SlotSize), 32); mine[key] = s; sent[key] = 0;
        }
        IntPtr p = At(Index, SlotStart + s * SlotSize); int seq = Marshal.ReadInt32(p, 32);
        Marshal.WriteInt32(p, 32, seq + 1); Thread.MemoryBarrier();
        Marshal.WriteInt32(p, 36, v.Length); Marshal.WriteInt64(p, 40, Now());
        Marshal.Copy(v, 0, new IntPtr(p.ToInt64() + 48), v.Length);
        Thread.MemoryBarrier(); Marshal.WriteInt32(p, 32, seq + 2); sent[key]++;
    }

    /// <summary>Neuester Stand vom anderen Spiel. Liefert die Anzahl der Zahlen, 0 = noch nichts da. age sind Millisekunden.</summary>
    public int Get(int peer, string key, float[] into, out long age)
    {
        age = long.MaxValue; if (closed || peer < 0 || peer > 3 || Marshal.ReadInt32(At(peer, 0)) != Magic) return 0;
        lock (gate)
        {
            string id = peer + ":" + key; Got g; if (!got.TryGetValue(id, out g)) got[id] = g = new Got();
            if (g.Slot < 0) g.Slot = Find(peer, key); if (g.Slot < 0) return 0;
            IntPtr p = At(peer, SlotStart + g.Slot * SlotSize);
            for (int i = 0; i < 50; i++)
            {
                int a = Marshal.ReadInt32(p, 32); if (a == 0) return 0; if ((a & 1) == 1) { Thread.Sleep(0); continue; }
                Thread.MemoryBarrier();
                int n = Math.Min(Marshal.ReadInt32(p, 36), into.Length); long t = Marshal.ReadInt64(p, 40);
                if (n > 0 && n <= MaxFloats) Marshal.Copy(new IntPtr(p.ToInt64() + 48), into, 0, n);
                Thread.MemoryBarrier(); if (Marshal.ReadInt32(p, 32) != a) continue;
                if (t != g.Time) { g.Time = t; g.Count++; } age = Now() - t; return n;
            }
            return 0;
        }
    }
    int Find(int peer, string key)
    {
        byte[] b = new byte[32];
        for (int s = 0; s < Slots; s++) { Marshal.Copy(At(peer, SlotStart + s * SlotSize), b, 0, 32); int n = Array.IndexOf(b, (byte)0); if (n == 0) return -1; if (Encoding.ASCII.GetString(b, 0, n < 0 ? 32 : n) == key) return s; }
        return -1;
    }

    /// <summary>Ereignis, das genau einmal ankommen soll, zum Beispiel ein Treffer. Höchstens 1000 Bytes Text.</summary>
    public void Send(string text)
    {
        byte[] b = Encoding.UTF8.GetBytes(text); if (b.Length > EventSize - 8) throw new ArgumentException("CalcyLink: Ereignis zu lang");
        lock (gate)
        {
            if (closed) return; IntPtr p = At(Index, EventStart + eventsSent % Events * EventSize);
            Marshal.WriteInt32(p, 0, 0); Thread.MemoryBarrier(); Marshal.WriteInt32(p, 4, b.Length); Marshal.Copy(b, 0, new IntPtr(p.ToInt64() + 8), b.Length);
            Thread.MemoryBarrier(); eventsSent++; Marshal.WriteInt32(p, 0, eventsSent); Marshal.WriteInt32(At(Index, 16), eventsSent);
        }
    }
    /// <summary>In einer Schleife aufrufen, bis false kommt.</summary>
    public bool Read(int peer, out string text)
    {
        text = null; if (closed || peer < 0 || peer > 3 || peer == Index || Marshal.ReadInt32(At(peer, 0)) != Magic) return false;
        lock (gate)
        {
            int head = Marshal.ReadInt32(At(peer, 16)); if (head - cursor[peer] > Events) cursor[peer] = head - Events;
            while (cursor[peer] < head)
            {
                int want = ++cursor[peer]; IntPtr p = At(peer, EventStart + (want - 1) % Events * EventSize);
                if (Marshal.ReadInt32(p, 0) != want) continue; int n = Marshal.ReadInt32(p, 4); if (n < 0 || n > EventSize - 8) continue;
                byte[] b = new byte[n]; Marshal.Copy(new IntPtr(p.ToInt64() + 8), b, 0, n); Thread.MemoryBarrier(); if (Marshal.ReadInt32(p, 0) != want) continue;
                eventsGot[peer]++; text = Encoding.UTF8.GetString(b); return true;
            }
            return false;
        }
    }

    /// <summary>Große Daten wie Modelle, Texturen oder ein Bild. capacity bestimmt der erste Aufruf und bleibt dann gleich.</summary>
    public void PutBlob(string key, byte[] data, int length, int capacity)
    {
        lock (gate)
        {
            if (closed) return; Blob b; string id = "w:" + key;
            if (!blobs.TryGetValue(id, out b))
            {
                b = new Blob(); b.Cap = Math.Max(length, capacity);
                b.Map = CreateFileMappingW(new IntPtr(-1), IntPtr.Zero, 4, 0, (uint)b.Cap + 16, "Local\\" + name + "-" + Index + "-" + key); if (b.Map == IntPtr.Zero) throw new IOException("CalcyLink: Blob nicht angelegt");
                b.Mem = MapViewOfFile(b.Map, 6, 0, 0, UIntPtr.Zero); if (b.Mem == IntPtr.Zero) { CloseHandle(b.Map); throw new IOException("CalcyLink: Blob nicht lesbar"); } Marshal.WriteInt32(b.Mem, 8, b.Cap); blobs[id] = b;
            }
            if (length > b.Cap) throw new ArgumentException("CalcyLink: Blob größer als capacity");
            int seq = Marshal.ReadInt32(b.Mem, 0); Marshal.WriteInt32(b.Mem, 0, seq + 1); Thread.MemoryBarrier();
            Marshal.WriteInt32(b.Mem, 4, length); Marshal.Copy(data, 0, new IntPtr(b.Mem.ToInt64() + 16), length);
            Thread.MemoryBarrier(); Marshal.WriteInt32(b.Mem, 0, seq + 2);
            long n; sent.TryGetValue("blob:" + key, out n); sent["blob:" + key] = n + 1;
        }
    }
    /// <summary>Liefert null, wenn es seit version nichts Neues gibt. version beginnt bei 0.</summary>
    public byte[] GetBlob(int peer, string key, ref int version)
    {
        lock (gate)
        {
            if (closed) return null; Blob b; string id = peer + ":" + key;
            if (!blobs.TryGetValue(id, out b))
            {
                IntPtr m = OpenFileMappingW(4, false, "Local\\" + name + "-" + peer + "-" + key); if (m == IntPtr.Zero) return null;
                b = new Blob(); b.Map = m; b.Mem = MapViewOfFile(m, 4, 0, 0, UIntPtr.Zero); if (b.Mem == IntPtr.Zero) { CloseHandle(m); return null; } blobs[id] = b;
            }
            int a = Marshal.ReadInt32(b.Mem, 0); if (a == version || a == 0 || (a & 1) == 1) return null; Thread.MemoryBarrier();
            int n = Marshal.ReadInt32(b.Mem, 4); if (n < 0 || n > Marshal.ReadInt32(b.Mem, 8)) return null;
            byte[] d = new byte[n]; Marshal.Copy(new IntPtr(b.Mem.ToInt64() + 16), d, 0, n); Thread.MemoryBarrier(); if (Marshal.ReadInt32(b.Mem, 0) != a) return null;
            version = a; Got g; string k = peer + ":blob:" + key; if (!got.TryGetValue(k, out g)) got[k] = g = new Got(); g.Count++; g.Time = Now(); return d;
        }
    }

    /// <summary>Ein Wert, den Claude beim Testen mit link_check lesen will, zum Beispiel Say("treffer", 3) oder Say("fehler", "Arm nicht gefunden").</summary>
    public void Say(string key, object value) { lock (gate) { if (said.Count < 40 || said.ContainsKey(key)) said[key] = Convert.ToString(value, CultureInfo.InvariantCulture); } }

    // Künstliche Bewegungen von Calcy (link_simulate): "name ms 0,1,0;0,1,1". Ersetzen so lange das echte Set.
    void ReadInput(long now)
    {
        if (string.IsNullOrEmpty(inputFile) || !File.Exists(inputFile)) return; string t;
        using (FileStream f = new FileStream(inputFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            if (f.Length <= inputAt) return; f.Seek(inputAt, SeekOrigin.Begin); byte[] b = new byte[f.Length - inputAt]; int n = f.Read(b, 0, b.Length);
            int end = Array.LastIndexOf(b, (byte)10, n - 1); if (end < 0) return; inputAt += end + 1; t = Encoding.UTF8.GetString(b, 0, end);
        }
        foreach (string line in t.Split('\n'))
        {
            string[] p = line.Trim().Split(' '); int ms; if (p.Length != 3 || !int.TryParse(p[1], out ms)) continue;
            string[] rows = p[2].Split(';'); float[][] pts = new float[rows.Length][];
            for (int i = 0; i < rows.Length; i++) { string[] c = rows[i].Split(','); pts[i] = new float[c.Length]; for (int k = 0; k < c.Length; k++) pts[i][k] = float.Parse(c[k], NumberStyles.Float, CultureInfo.InvariantCulture); }
            lock (gate) moves[p[0]] = new Move { Start = now, Ms = Math.Max(1, ms), Points = pts };
        }
    }
    static float[] Along(float[][] p, float t)
    {
        if (p.Length == 1) return p[0]; float x = t * (p.Length - 1); int i = Math.Min((int)x, p.Length - 2); float f = x - i; float[] r = new float[p[i].Length];
        for (int k = 0; k < r.Length; k++) r[k] = p[i][k] + ((k < p[i + 1].Length ? p[i + 1][k] : p[i][k]) - p[i][k]) * f; return r;
    }

    void WriteState(long now)
    {
        if (string.IsNullOrEmpty(stateFile)) return; StringBuilder s = new StringBuilder();
        lock (gate)
        {
            s.Append("{\"index\":").Append(Index).Append(",\"time\":").Append(now).Append(",\"ticks\":").Append(ticks).Append(",\"eventsSent\":").Append(eventsSent).Append(",\"sent\":{");
            Join(s, sent, delegate(KeyValuePair<string, long> e) { return Q(e.Key) + ":" + e.Value; }); s.Append("},\"peers\":{"); bool first = true;
            for (int i = 0; i < 4; i++)
            {
                if (i == Index || Marshal.ReadInt32(At(i, 0)) != Magic) continue; if (!first) s.Append(','); first = false; string pre = i + ":"; bool f2 = true;
                s.Append('"').Append(i).Append("\":{\"alive\":").Append(Alive(i) ? "true" : "false").Append(",\"events\":").Append(eventsGot[i]).Append(",\"got\":{");
                foreach (KeyValuePair<string, Got> g in got) if (g.Key.StartsWith(pre, StringComparison.Ordinal)) { if (!f2) s.Append(','); f2 = false; s.Append(Q(g.Key.Substring(2))).Append(':').Append(g.Value.Count); }
                s.Append("}}");
            }
            s.Append("},\"say\":{"); Join(s, said, delegate(KeyValuePair<string, string> e) { return Q(e.Key) + ":" + Q(e.Value); }); s.Append("},\"simulated\":["); Join(s, moves, delegate(KeyValuePair<string, Move> e) { return Q(e.Key); }); s.Append("]}");
        }
        File.WriteAllText(stateFile, s.ToString(), new UTF8Encoding(false));
    }
    delegate string Show<T>(T e);
    static void Join<T>(StringBuilder s, IEnumerable<T> l, Show<T> show) { bool first = true; foreach (T e in l) { if (!first) s.Append(','); first = false; s.Append(show(e)); } }
    static string Q(string v) { StringBuilder s = new StringBuilder("\""); foreach (char c in v.Length > 300 ? v.Substring(0, 300) : v) { if (c == '"' || c == '\\') s.Append('\\').Append(c); else if (c < 32) s.Append(' '); else s.Append(c); } return s.Append('"').ToString(); }

    /// <summary>Beim Beenden des Spiels aufrufen.</summary>
    public void Dispose()
    {
        lock (gate)
        {
            if (closed) return; closed = true; Marshal.WriteInt64(At(Index, 8), 0);
            foreach (Blob b in blobs.Values) { UnmapViewOfFile(b.Mem); CloseHandle(b.Map); }
        }
        // Der gemeinsame Speicher bleibt bis zum Prozessende eingeblendet, damit ein später Aufruf von Alive nicht abstürzt.
    }
}
