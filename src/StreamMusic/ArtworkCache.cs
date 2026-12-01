namespace StreamMusic;

public record ArtworkMessage(string VideoId, string SessionId, string Base64);

public sealed class ArtworkCache
{
    private readonly object gate = new();
    private readonly Dictionary<string,byte[]> images = [];
    private readonly Queue<string> order = new();
    public void Receive(ArtworkMessage message, PlayerSnapshot player)
    {
        if (message.VideoId != player.VideoId || message.SessionId != player.SessionId || message.Base64 is null
            || message.Base64.Length > 60000 || !System.Text.RegularExpressions.Regex.IsMatch(message.VideoId, "^[a-zA-Z0-9_-]{11}$")) return;
        byte[] bytes;
        try { bytes = Convert.FromBase64String(message.Base64); } catch (FormatException) { return; }
        if (bytes.Length is < 4 or > 45000 || bytes[0] != 0xff || bytes[1] != 0xd8 || bytes[2] != 0xff || bytes[^2] != 0xff || bytes[^1] != 0xd9) return;
        lock (gate)
        {
            if (!images.ContainsKey(message.VideoId)) order.Enqueue(message.VideoId);
            images[message.VideoId] = bytes;
            while (order.Count > 10) images.Remove(order.Dequeue());
        }
    }
    public byte[]? Get(string id) { lock (gate) return images.GetValueOrDefault(id); }
    public string? Url(string id) => Get(id) is null ? null : "/api/artwork/" + Uri.EscapeDataString(id);
}
