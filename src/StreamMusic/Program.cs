using System.Net;
using System.Security.Cryptography;
using StreamMusic;

var dataDirectory = Environment.GetEnvironmentVariable("STREAMMUSIC_DATA")
    ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StreamMusic", "data");
Directory.CreateDirectory(dataDirectory);
using var instance = new Mutex(true, "Local\\StreamMusic-" + Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(dataDirectory)))[..16], out var firstInstance);
if (!firstInstance) return;
var keyPath = Path.Combine(dataDirectory, "api-key.txt");
if (!File.Exists(keyPath)) File.WriteAllText(keyPath, Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));
var apiKey = File.ReadAllText(keyPath).Trim();
var port = int.TryParse(Environment.GetEnvironmentVariable("STREAMMUSIC_PORT"), out var configuredPort) ? configuredPort : 17845;
var address = $"http://127.0.0.1:{port}";
var builder = WebApplication.CreateBuilder(new WebApplicationOptions { Args = args, ContentRootPath = AppContext.BaseDirectory });
builder.WebHost.UseKestrel(options => { options.Listen(IPAddress.Loopback, port); options.Limits.MaxRequestBodySize = 8192; });
builder.Logging.ClearProviders();
builder.Services.AddSingleton<IStateStore>(_ => new StateStore(Path.Combine(dataDirectory, "queue.db")));
builder.Services.AddSingleton<BrowserBridge>();
builder.Services.AddSingleton<IBrowserBridge>(sp => sp.GetRequiredService<BrowserBridge>());
builder.Services.AddSingleton<QueueEngine>();
builder.Services.AddSingleton<ArtworkCache>();
builder.Services.AddHostedService<QueueWorker>();
var app = builder.Build();
var engine = app.Services.GetRequiredService<QueueEngine>();
var bridge = app.Services.GetRequiredService<BrowserBridge>();
bridge.Snapshot += engine.Observe;
bridge.Disconnected += engine.Disconnect;
var artwork = app.Services.GetRequiredService<ArtworkCache>();
bridge.Artwork += message => artwork.Receive(message,engine.View().Player);
app.Use(async (context, next) =>
{
    if (context.Request.Host.Host != "127.0.0.1" || context.Request.Host.Port != port)
    { context.Response.StatusCode = 403; return; }
    var origin = context.Request.Headers.Origin.ToString();
    var extension = origin.StartsWith("chrome-extension://", StringComparison.Ordinal);
    if (origin.Length != 0 && origin != address && !extension)
    { context.Response.StatusCode = 403; return; }
    context.Response.Headers["X-Content-Type-Options"] = "nosniff";
    context.Response.Headers["Referrer-Policy"] = "no-referrer";
    var stylePolicy = context.Request.Path == "/overlay.html" ? "'self' 'unsafe-inline'" : "'self'";
    context.Response.Headers["Content-Security-Policy"] = $"default-src 'self'; img-src 'self' https://i.ytimg.com https://*.googleusercontent.com https://*.ggpht.com; style-src {stylePolicy}; script-src 'self'; connect-src 'self'; frame-ancestors 'none'";
    context.Response.Headers.CacheControl = "no-store";
    var botCommand = HttpMethods.IsPost(context.Request.Method)
        && (context.Request.Path == "/api/request" || context.Request.Path == "/api/skip");
    var needsKey = context.Request.Path == "/bridge" || extension || (!HttpMethods.IsGet(context.Request.Method) && !botCommand);
    if (needsKey)
    {
        var supplied = context.Request.Path == "/bridge" ? context.Request.Query["key"].ToString() : context.Request.Headers["X-Api-Key"].ToString();
        if (supplied.Length != apiKey.Length || !CryptographicOperations.FixedTimeEquals(System.Text.Encoding.UTF8.GetBytes(supplied), System.Text.Encoding.UTF8.GetBytes(apiKey)))
        { context.Response.StatusCode = 401; return; }
    }
    await next();
});
app.UseWebSockets(new() { KeepAliveInterval = TimeSpan.FromSeconds(15) });
app.UseDefaultFiles();
app.UseStaticFiles();
app.MapGet("/health", () => Results.Ok(new { status = "ok", version = "0.2.1" }));
app.MapGet("/api/setup", () => new { apiKey, address, widgetUrl = address + "/overlay.html" });
app.MapGet("/api/state", () => engine.View());
app.MapGet("/api/now", () => { var state = engine.View(); return new { visible = state.Connected && state.Player.Playing, player = state.Player, artworkUrl = artwork.Url(state.Player.VideoId) }; });
app.MapGet("/api/artwork/{id}", (string id) => artwork.Get(id) is { } bytes ? Results.Bytes(bytes,"image/jpeg") : Results.NotFound());
app.MapGet("/api/song", () => Results.Text(engine.Song()));
app.MapPost("/api/request", async (HttpContext context) =>
{
    using var reader = new StreamReader(context.Request.Body);
    var body = await reader.ReadToEndAsync(context.RequestAborted);
    var trimmed = body.TrimStart();
    string? link;
    string? user = context.Request.Query["user"].FirstOrDefault();
    // Mix It Up 1.6.x labels raw request bodies application/json and cannot override
    // Content-Type through custom headers. Parse a JSON envelope only when present.
    var jsonEnvelope = trimmed.Length > 0 && trimmed[0] is '{' or '[' or '"';
    if (context.Request.HasJsonContentType() && jsonEnvelope)
    {
        try
        {
            var request = System.Text.Json.JsonSerializer.Deserialize<SongRequest>(body, new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web));
            link = request?.Url;
            user = request?.User ?? user;
        }
        catch (System.Text.Json.JsonException)
        { return Results.Text("Некорректный JSON: ожидаются строковые поля url и необязательное user.", statusCode:400); }
    }
    else
    {
        link = body;
    }
    var reply = await engine.RequestAsync(link, context.RequestAborted, user);
    return Results.Text(reply.Message);
});
app.MapPost("/api/skip", async Task<IResult> (HttpContext context) => Results.Text((await engine.VoteSkipAsync(context.Request.Query["user"].FirstOrDefault(), context.RequestAborted)).Message));
app.MapPost("/api/player/skip", async Task<IResult> (HttpContext context) => Results.Text((await engine.SkipAsync(context.RequestAborted)).Message));
app.MapDelete("/api/queue", () => engine.Remove());
app.MapDelete("/api/queue/{id}", (string id) => engine.Remove(id));
app.MapPut("/api/settings", (Limits limits) => engine.Configure(limits));
app.MapPost("/api/resolve", (Resolution resolution) => engine.ResolveTransfer(resolution.Delivered));
app.Map("/bridge", async context =>
{
    if (!context.WebSockets.IsWebSocketRequest) { context.Response.StatusCode = 400; return; }
    using var socket = await context.WebSockets.AcceptWebSocketAsync();
    await bridge.RunAsync(socket, context.RequestAborted);
});
try { await app.RunAsync(); }
catch (Exception ex)
{
    File.AppendAllText(Path.Combine(dataDirectory, "startup-error.log"), $"{DateTimeOffset.Now:O} {ex}\n");
    Environment.ExitCode = 1;
}

public record Resolution(bool Delivered);
public record SongRequest(string? Url, string? User = null);
public sealed class QueueWorker(QueueEngine engine) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(500));
            while (await timer.WaitForNextTickAsync(stoppingToken)) await engine.PumpAsync(stoppingToken);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
        catch { Environment.ExitCode = 1; throw; }
    }
}
