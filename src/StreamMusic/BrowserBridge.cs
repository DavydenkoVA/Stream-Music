using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text.Json;

namespace StreamMusic;

public interface IBrowserBridge
{
    bool Connected { get; }
    Task<CommandResult> SendAsync(string kind, object payload, string? operationId = null, CancellationToken cancellation = default);
}

public sealed class BrowserBridge : IBrowserBridge
{
    private WebSocket? socket;
    private readonly SemaphoreSlim sendGate = new(1);
    private readonly ConcurrentDictionary<string, TaskCompletionSource<CommandResult>> pending = new();
    public event Action<PlayerSnapshot>? Snapshot;
    public event Action<ArtworkMessage>? Artwork;
    public event Action? Disconnected;
    public bool Connected => socket?.State == WebSocketState.Open;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task<CommandResult> SendAsync(string kind, object payload, string? operationId = null, CancellationToken cancellation = default)
    {
        var id = operationId ?? Guid.NewGuid().ToString("N");
        var waiter = new TaskCompletionSource<CommandResult>(TaskCreationOptions.RunContinuationsAsynchronously);
        if (!pending.TryAdd(id, waiter)) return new(false, "Операция уже выполняется", Uncertain: true);
        try
        {
            await sendGate.WaitAsync(cancellation);
            try
            {
                var active = socket;
                if (active?.State != WebSocketState.Open) return new(false, "Вкладка отключена");
                var bytes = JsonSerializer.SerializeToUtf8Bytes(new { id, kind, payload }, Json);
                await active.SendAsync(bytes, WebSocketMessageType.Text, true, cancellation);
            }
            finally { sendGate.Release(); }
            return await waiter.Task.WaitAsync(TimeSpan.FromSeconds(6), cancellation);
        }
        catch (Exception ex) when (ex is TimeoutException or OperationCanceledException or WebSocketException)
        { return new(false, "Нет подтверждения от вкладки", Uncertain: kind == "insert"); }
        finally { pending.TryRemove(id, out _); }
    }

    public async Task RunAsync(WebSocket incoming, CancellationToken cancellation)
    {
        if (Interlocked.CompareExchange(ref socket, incoming, null) is not null)
        {
            await incoming.CloseAsync(WebSocketCloseStatus.PolicyViolation, "Уже подключено расширение", cancellation);
            return;
        }
        try
        {
            var buffer = new byte[65536];
            while (incoming.State == WebSocketState.Open && !cancellation.IsCancellationRequested)
            {
                var count = 0;
                WebSocketReceiveResult frame;
                do
                {
                    if (count == buffer.Length) throw new InvalidDataException("Слишком большое сообщение");
                    frame = await incoming.ReceiveAsync(new ArraySegment<byte>(buffer, count, buffer.Length - count), cancellation);
                    if (frame.MessageType == WebSocketMessageType.Close) return;
                    count += frame.Count;
                } while (!frame.EndOfMessage);
                if (frame.MessageType != WebSocketMessageType.Text) continue;
                using var document = JsonDocument.Parse(buffer.AsMemory(0, count));
                var root = document.RootElement;
                if (root.TryGetProperty("kind", out var kind) && kind.GetString() == "snapshot")
                {
                    var snapshot = root.GetProperty("payload").Deserialize<PlayerSnapshot>(Json);
                    if (snapshot is not null) Snapshot?.Invoke(snapshot);
                }
                else if (kind.ValueKind == JsonValueKind.String && kind.GetString() == "artwork")
                {
                    var artwork = root.GetProperty("payload").Deserialize<ArtworkMessage>(Json);
                    if (artwork is not null) Artwork?.Invoke(artwork);
                }
                else if (root.TryGetProperty("id", out var id) && pending.TryGetValue(id.GetString() ?? "", out var waiter))
                {
                    var result = root.GetProperty("result").Deserialize<CommandResult>(Json);
                    waiter.TrySetResult(result ?? new(false, "Некорректный ответ"));
                }
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or JsonException or InvalidDataException) { }
        finally
        {
            Interlocked.CompareExchange(ref socket, null, incoming);
            foreach (var waiter in pending.Values) waiter.TrySetResult(new(false, "Связь потеряна", Uncertain: true));
            Disconnected?.Invoke();
        }
    }
}
