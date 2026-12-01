using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace StreamMusic;

public interface IStateStore { SavedState Load(); void Save(SavedState state); }

// Windows ships SQLite. Using the native API keeps offline builds reproducible without NuGet.
public sealed class StateStore : IStateStore, IDisposable
{
    private IntPtr db;
    public StateStore(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        Check(Sqlite.Open(Utf8(path), out db));
        Sqlite.BusyTimeout(db, 3000);
        Execute("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL);");
    }
    public SavedState Load()
    {
        Check(Sqlite.Prepare(db, Utf8("SELECT json FROM state WHERE id=1"), -1, out var statement, IntPtr.Zero));
        try
        {
            var code = Sqlite.Step(statement);
            if (code == 101) return new();
            if (code != 100) Check(code);
            var json = Marshal.PtrToStringUTF8(Sqlite.ColumnText(statement, 0))!;
            return JsonSerializer.Deserialize<SavedState>(json) ?? throw new InvalidDataException("Повреждена сохранённая очередь.");
        }
        finally { Sqlite.Finalize(statement); }
    }
    public void Save(SavedState state)
    {
        Check(Sqlite.Prepare(db, Utf8("INSERT INTO state(id,json) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET json=excluded.json"), -1, out var statement, IntPtr.Zero));
        try
        {
            var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(state));
            Check(Sqlite.BindText(statement, 1, bytes, bytes.Length, new IntPtr(-1)));
            var code = Sqlite.Step(statement);
            if (code != 101) Check(code);
        }
        finally { Sqlite.Finalize(statement); }
    }
    private void Execute(string sql) => Check(Sqlite.Exec(db, Utf8(sql), IntPtr.Zero, IntPtr.Zero, out _));
    private void Check(int code)
    {
        if (code != 0) throw new IOException($"SQLite ({code}): {Marshal.PtrToStringUTF8(Sqlite.Error(db))}");
    }
    private static byte[] Utf8(string text) => Encoding.UTF8.GetBytes(text + '\0');
    public void Dispose() { if (db != IntPtr.Zero) { Sqlite.Close(db); db = IntPtr.Zero; } }
    private static class Sqlite
    {
        private const string Library = "winsqlite3.dll";
        [DllImport(Library, EntryPoint="sqlite3_open", CallingConvention=CallingConvention.Cdecl)] internal static extern int Open(byte[] name, out IntPtr db);
        [DllImport(Library, EntryPoint="sqlite3_close", CallingConvention=CallingConvention.Cdecl)] internal static extern int Close(IntPtr db);
        [DllImport(Library, EntryPoint="sqlite3_busy_timeout", CallingConvention=CallingConvention.Cdecl)] internal static extern int BusyTimeout(IntPtr db, int ms);
        [DllImport(Library, EntryPoint="sqlite3_exec", CallingConvention=CallingConvention.Cdecl)] internal static extern int Exec(IntPtr db, byte[] sql, IntPtr callback, IntPtr arg, out IntPtr error);
        [DllImport(Library, EntryPoint="sqlite3_prepare_v2", CallingConvention=CallingConvention.Cdecl)] internal static extern int Prepare(IntPtr db, byte[] sql, int length, out IntPtr stmt, IntPtr tail);
        [DllImport(Library, EntryPoint="sqlite3_bind_text", CallingConvention=CallingConvention.Cdecl)] internal static extern int BindText(IntPtr stmt, int index, byte[] text, int length, IntPtr destructor);
        [DllImport(Library, EntryPoint="sqlite3_step", CallingConvention=CallingConvention.Cdecl)] internal static extern int Step(IntPtr stmt);
        [DllImport(Library, EntryPoint="sqlite3_column_text", CallingConvention=CallingConvention.Cdecl)] internal static extern IntPtr ColumnText(IntPtr stmt, int column);
        [DllImport(Library, EntryPoint="sqlite3_finalize", CallingConvention=CallingConvention.Cdecl)] internal static extern int Finalize(IntPtr stmt);
        [DllImport(Library, EntryPoint="sqlite3_errmsg", CallingConvention=CallingConvention.Cdecl)] internal static extern IntPtr Error(IntPtr db);
    }
}
