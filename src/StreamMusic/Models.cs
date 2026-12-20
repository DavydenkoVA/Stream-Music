namespace StreamMusic;

public record Track(string VideoId, string Title, string Artist, int DurationSeconds, string Thumbnail = "");
public record RequestItem(string Id, Track Track, DateTimeOffset CreatedAt, string? RequestedBy = null);
public record Limits(int QueueLimit = 10, int MaxDurationSeconds = 600, int SkipVotes = 3);
public record PendingRemoval(RequestItem Request);
public record Transfer(string RequestId, string VideoId, string BaselineVideoId, string OperationId, bool Confirmed = false, string SessionId = "");
public record ActiveRequest(RequestItem Request, string SessionId);
public record PlaybackFact(string RequestId, string SessionId);
public class SavedState
{
    public List<RequestItem> Waiting { get; set; } = [];
    public Limits Limits { get; set; } = new();
    public Transfer? Transfer { get; set; }
    public string? PlayingRequestVideoId { get; set; }
    public ActiveRequest? Active { get; set; }
    public Dictionary<string, string> PlaybackSessions { get; set; } = [];
    public List<string> Events { get; set; } = [];
    public List<PendingRemoval> Removals { get; set; } = [];
}
public record PlayerSnapshot(
    string VideoId = "", string Title = "", string Artist = "", string Thumbnail = "",
    bool Playing = false, bool Paused = false, bool PlaylistLoaded = false,
    bool QueueReadable = false, string[]? Upcoming = null, string SessionId = "", string Error = "",
    int? TabId = null, string TabTitle = "", string TabUrl = "", PlaybackFact[]? Ended = null, int CompletionProtocol = 0, string AdapterVersion = "");
public record Reply(bool Ok, string Message);
public record Validation(bool Ok, string Error, Track? Track);
public record CommandResult(bool Ok, string Error = "", Track? Track = null, bool Uncertain = false, PlaybackFact? Skipped = null);
public record PanelState(bool Connected, PlayerSnapshot Player, RequestItem[] Waiting, Limits Limits,
    Transfer? Transfer, string[] Events, string? Problem, ActiveRequest? Active = null,
    PendingRemoval[]? Removals = null, int SkipVoteCount = 0);

public static class VideoLink
{
    public static string? Parse(string? input)
    {
        if (input is null || input.Length > 2048 || !Uri.TryCreate(input.Trim(), UriKind.Absolute, out var uri)
            || uri.Scheme != "https" || !string.IsNullOrEmpty(uri.UserInfo) || !uri.IsDefaultPort) return null;
        var host = uri.Host.ToLowerInvariant();
        string? id = null;
        if (host == "youtu.be") id = uri.AbsolutePath.Trim('/');
        else if (host is "youtube.com" or "www.youtube.com" or "music.youtube.com" or "m.youtube.com")
        {
            if (uri.AbsolutePath == "/watch")
                id = Microsoft.AspNetCore.WebUtilities.QueryHelpers.ParseQuery(uri.Query).GetValueOrDefault("v").ToString();
            else if (uri.AbsolutePath.StartsWith("/shorts/", StringComparison.Ordinal)) id = uri.AbsolutePath[8..].Trim('/');
        }
        return id is not null && System.Text.RegularExpressions.Regex.IsMatch(id, "^[a-zA-Z0-9_-]{11}$") ? id : null;
    }
}
