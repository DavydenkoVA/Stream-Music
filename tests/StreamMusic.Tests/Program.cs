using StreamMusic;
using System.Text.Json;

var passed = 0;
await Test("URL normalisation and host validation", () =>
{
    Equal("aaaaaaaaaaa", VideoLink.Parse("https://music.youtube.com/watch?v=aaaaaaaaaaa&list=PL123"));
    Equal("aaaaaaaaaaa", VideoLink.Parse("https://youtu.be/aaaaaaaaaaa?t=3"));
    foreach (var bad in new[] { "https://youtube.com.evil.test/watch?v=aaaaaaaaaaa", "https://music.youtube.com/playlist?list=123", "http://youtube.com/watch?v=aaaaaaaaaaa", "https://youtube.com@evil.test/watch?v=aaaaaaaaaaa", "https://youtube.com/watch?v=bad" }) Equal<string?>(null, VideoLink.Parse(bad));
    return Task.CompletedTask;
});
await Test("Closed tab rejects without validation", async () =>
{
    var (engine, bridge, _) = Create(); bridge.Connected = false;
    True(!(await engine.RequestAsync(Link("a"))).Ok); Equal(0, bridge.Calls.Count);
});
await Test("Paused accepts but does not insert or skip; song is hidden", async () =>
{
    var (engine, bridge, _) = Create(); engine.Observe(Snapshot(paused:true));
    True((await engine.RequestAsync(Link("a"))).Ok);
    await engine.PumpAsync(); await engine.SkipAsync(default);
    Equal(1, engine.View().Waiting.Length); Equal("Сейчас ничего не играет", engine.Song());
    Equal(0, bridge.Calls.Count(x => x.Kind is "insert" or "skip"));
});
await Test("Handoff consumes capacity until playback starts", async () =>
{
    var (engine, bridge, _) = Create(); engine.Configure(new(2,600));
    True((await engine.RequestAsync(Link("a"))).Ok); True((await engine.RequestAsync(Link("b"))).Ok);
    True(!(await engine.RequestAsync(Link("c"))).Ok);
    await engine.PumpAsync(); Equal(2, engine.View().Waiting.Length); Equal(Id("a"), engine.View().Transfer?.VideoId);
    True(!(await engine.RequestAsync(Link("c"))).Ok); True(!(await engine.RequestAsync(Link("a"))).Ok);
    await engine.PumpAsync(); Equal(1, bridge.Calls.Count(x => x.Kind == "insert"));
    engine.Observe(Snapshot(Id("a"))); await engine.PumpAsync();
    True((await engine.RequestAsync(Link("c"))).Ok);
    Equal(Id("b"), engine.View().Transfer?.VideoId); Equal(Id("a"), engine.View().Active?.Request.Track.VideoId); Equal(2, engine.View().Waiting.Length);
});
await Test("Skips through external requests keep FIFO when the player loses playlist metadata", async () =>
{
    var (engine, bridge, _) = Create();
    await engine.RequestAsync(Link("a")); await engine.RequestAsync(Link("b")); await engine.RequestAsync(Link("c"));
    await engine.PumpAsync();
    foreach (var id in new[] { "a", "b" })
    {
        await engine.SkipAsync(default);
        engine.Observe(Snapshot(Id(id)) with { PlaylistLoaded = false });
        await engine.PumpAsync();
    }
    Equal("aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc", string.Join(',', bridge.Calls.Where(x => x.Kind == "insert").Select(x => x.Id)));
    Equal(1, engine.View().Waiting.Length);
});
await Test("External playing request permits new orders but an unrelated standalone video does not", async () =>
{
    var (engine, _, _) = Create();
    await engine.RequestAsync(Link("a")); await engine.PumpAsync();
    engine.Observe(Snapshot(Id("a")) with { PlaylistLoaded = false });
    True((await engine.RequestAsync(Link("b"))).Ok);
    engine.Observe(Snapshot(Id("y")) with { PlaylistLoaded = false });
    True(!(await engine.RequestAsync(Link("c"))).Ok);
});
await Test("Clear removes only waiting; handed-off order remains", async () =>
{
    var (engine, _, _) = Create(); await engine.RequestAsync(Link("a")); await engine.RequestAsync(Link("b"));
    await engine.PumpAsync(); True(engine.Remove().Ok);
    Equal(0, engine.View().Waiting.Length); Equal<Transfer?>(null, engine.View().Transfer);
});
await Test("Validation failures and duration do not consume capacity", async () =>
{
    var (engine, bridge, _) = Create(); bridge.Duration = 601;
    True(!(await engine.RequestAsync(Link("a"))).Ok); Equal(0, engine.View().Waiting.Length);
    bridge.Duration = 100; bridge.ValidationFailure = true;
    True(!(await engine.RequestAsync(Link("a"))).Ok); Equal(0, engine.View().Waiting.Length);
});
await Test("Lowering limits preserves historical orders", async () =>
{
    var (engine, _, _) = Create(); await engine.RequestAsync(Link("a")); await engine.RequestAsync(Link("b"));
    True(engine.Configure(new(1,60)).Ok); Equal(2, engine.View().Waiting.Length);
    True(!(await engine.RequestAsync(Link("c"))).Ok);
});
await Test("Uncertain insertion survives restart and is never blindly retried", async () =>
{
    var (engine, bridge, store) = Create(); await engine.RequestAsync(Link("a")); bridge.Uncertain = true;
    await engine.PumpAsync(); Equal(1, engine.View().Waiting.Length);
    var recovered = new QueueEngine(store,bridge); recovered.Observe(Snapshot());
    await recovered.PumpAsync(); Equal(1, bridge.Calls.Count(x => x.Kind == "insert"));
    recovered.Observe(Snapshot(upcoming:[Id("a")]));
    Equal(1, recovered.View().Waiting.Length); True(recovered.View().Transfer!.Confirmed);
    recovered.Observe(Snapshot(Id("a"))); Equal<Transfer?>(null,recovered.View().Transfer);
});
await Test("Operator confirms delivery without allowing B ahead of A", async () =>
{
    var (engine, bridge, _) = Create(); await engine.RequestAsync(Link("a")); await engine.RequestAsync(Link("b")); bridge.Uncertain=true;
    await engine.PumpAsync(); True(engine.ResolveTransfer(true).Ok); await engine.PumpAsync();
    Equal(Id("a"),engine.View().Transfer?.VideoId); Equal(1,bridge.Calls.Count(x=>x.Kind=="insert"));
});
await Test("Missing handed-off track is retained rather than marked completed", async () =>
{
    var (engine, _, _) = Create(); await engine.RequestAsync(Link("a")); await engine.RequestAsync(Link("b"));
    await engine.PumpAsync(); engine.Observe(Snapshot(Id("y"))); await engine.PumpAsync();
    Equal(Id("a"),engine.View().Transfer?.VideoId); Equal(2,engine.View().Waiting.Length);
});
await Test("Queue persists in real SQLite across close/reopen", () =>
{
    var path=Path.Combine(Path.GetTempPath(),"streammusic-test-"+Guid.NewGuid()+".db");
    try {
        using(var db=new StateStore(path)){var state=new SavedState();state.Waiting.Add(new("request",new(Id("a"),"Кириллица ' quote","Artist",42),DateTimeOffset.UtcNow,"Зритель & Co"));db.Save(state);}
        using(var db=new StateStore(path)){Equal("Кириллица ' quote",db.Load().Waiting.Single().Track.Title);Equal("Зритель & Co",db.Load().Waiting.Single().RequestedBy);}
    } finally { foreach(var suffix in new[]{"","-wal","-shm"})if(File.Exists(path+suffix))File.Delete(path+suffix); }
    return Task.CompletedTask;
});
await Test("Concurrent orders retain arrival order through validation", async () =>
{
    var (engine, bridge, _) = Create(); bridge.ValidationDelay = 100;
    var first = engine.RequestAsync(Link("a"));
    var second = engine.RequestAsync(Link("b"));
    True((await first).Ok); True((await second).Ok);
    Equal(Id("a"),engine.View().Waiting[0].Track.VideoId); Equal(Id("b"),engine.View().Waiting[1].Track.VideoId);
});
await Test("Tab change during validation prevents acceptance", async () =>
{
    var (engine, bridge, _) = Create(); bridge.ValidationDelay = 100;
    var request = engine.RequestAsync(Link("a"));
    engine.Observe(Snapshot() with { SessionId = "another-tab" });
    True(!(await request).Ok); Equal(0,engine.View().Waiting.Length);
});
await Test("Cancelled request cannot be accepted after validation returns", async () =>
{
    var (engine, bridge, _) = Create(); bridge.ValidationDelay = 100;
    using var cancellation = new CancellationTokenSource();
    var request=engine.RequestAsync(Link("a"),cancellation.Token); cancellation.Cancel();
    True(!(await request).Ok); Equal(0,engine.View().Waiting.Length);
});
await Test("Switching tabs restores the handed-off order first", async () =>
{
    var (engine, bridge, _) = Create(); await engine.RequestAsync(Link("a")); await engine.RequestAsync(Link("b"));
    await engine.PumpAsync();
    engine.Observe(Snapshot() with { SessionId="new-tab", TabId=22, TabTitle="Другой плейлист" });
    Equal<Transfer?>(null,engine.View().Transfer);Equal(22,engine.View().Player.TabId);
    await engine.PumpAsync();Equal(Id("a"),engine.View().Transfer?.VideoId);Equal(2,bridge.Calls.Count(x=>x.Kind=="insert"));
});
await Test("Reconnected queue reconciles an existing order without reinserting", async () =>
{
    var (engine, bridge, _) = Create();await engine.RequestAsync(Link("a"));bridge.Uncertain=true;await engine.PumpAsync();
    engine.Observe(Snapshot(upcoming:[Id("a")]) with { SessionId="new-tab" });
    True(engine.View().Transfer!.Confirmed);Equal(1,engine.View().Waiting.Length);
    await engine.PumpAsync();Equal(1,bridge.Calls.Count(x=>x.Kind=="insert"));
});
await Test("Artwork accepts only current-page bounded JPEG and exposes a local URL", () =>
{
    var cache=new ArtworkCache();var player=Snapshot();var bytes=new byte[]{255,216,255,224,255,217};
    var message=new ArtworkMessage(player.VideoId,player.SessionId,Convert.ToBase64String(bytes));
    cache.Receive(message with {SessionId="other-page"},player);Equal<string?>(null,cache.Url(player.VideoId));
    cache.Receive(message with {Base64=Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes("<svg/>"))},player);Equal<string?>(null,cache.Url(player.VideoId));
    cache.Receive(message with {Base64=new string('A',60001)},player);Equal<string?>(null,cache.Url(player.VideoId));
    cache.Receive(message,player);Equal("/api/artwork/"+player.VideoId,cache.Url(player.VideoId));True(cache.Get(player.VideoId)!.SequenceEqual(bytes));
    return Task.CompletedTask;
});
await Test("Requester is optional, trimmed and retained across restart",async()=>
{
    var (engine,bridge,store)=Create();
    True((await engine.RequestAsync(Link("a"),requestedBy:"  Зритель & Co  ")).Ok);
    True((await engine.RequestAsync(Link("b"))).Ok);
    var restored=new QueueEngine(store,bridge);
    Equal("Зритель & Co",restored.View().Waiting[0].RequestedBy);Equal<string?>(null,restored.View().Waiting[1].RequestedBy);
    var legacy=JsonSerializer.Deserialize<RequestItem>("{\"Id\":\"old\",\"Track\":{\"VideoId\":\"aaaaaaaaaaa\",\"Title\":\"Old\",\"Artist\":\"Artist\",\"DurationSeconds\":100},\"CreatedAt\":\"2026-12-01T00:00:00Z\"}");
    Equal<string?>(null,legacy!.RequestedBy);
});
await Test("Invalid requester does not occupy queue or trigger browser validation",async()=>
{
    var (engine,bridge,_)=Create();
    True(!(await engine.RequestAsync(Link("a"),requestedBy:new string('x',101))).Ok);
    True(!(await engine.RequestAsync(Link("a"),requestedBy:"name\nother")).Ok);
    Equal(0,bridge.Calls.Count);Equal(0,engine.View().Waiting.Length);
});
await Test("Only a matching ended fact completes the active order",async()=>
{
    var (engine,_,_)=Create();await engine.RequestAsync(Link("a"));await engine.PumpAsync();
    engine.Observe(Snapshot(Id("a")));var request=engine.View().Active!.Request;
    engine.Observe(Snapshot(Id("a")) with { Ended=[new(request.Id,"other-page")] });
    True(engine.View().Active is not null);
    engine.Observe(Snapshot(Id("y")) with { Ended=[new(request.Id,"tab1")] });
    Equal<ActiveRequest?>(null,engine.View().Active);Equal(0,engine.View().Waiting.Length);
    engine.Observe(Snapshot(Id("y")) with { Ended=[new(request.Id,"tab1")] });
    Equal(0,engine.View().Waiting.Length);
});
await Test("A late ended fact can complete an interrupted order already returned to waiting",async()=>
{
    var (engine,_,_)=Create();await engine.RequestAsync(Link("a"));await engine.PumpAsync();engine.Observe(Snapshot(Id("a")));
    var request=engine.View().Active!.Request;
    engine.Observe(Snapshot(Id("y")));Equal(1,engine.View().Waiting.Length);
    engine.Observe(Snapshot(Id("y")) with {Ended=[new(request.Id,"tab1")]});Equal(0,engine.View().Waiting.Length);
});
await Test("Interrupted active order survives restart with metadata and returns before waiting orders",async()=>
{
    var (engine,bridge,store)=Create();engine.Configure(new(1,600));
    await engine.RequestAsync(Link("a"),requestedBy:"viewer");await engine.PumpAsync();engine.Observe(Snapshot(Id("a")));
    var id=engine.View().Active!.Request.Id;
    await engine.RequestAsync(Link("b"));await engine.PumpAsync();
    var restored=new QueueEngine(store,bridge);restored.Observe(Snapshot(Id("y")) with {SessionId="reopened"});
    Equal(id,restored.View().Waiting[0].Id);Equal("viewer",restored.View().Waiting[0].RequestedBy);
    Equal(2,restored.View().Waiting.Length);True(!(await restored.RequestAsync(Link("c"))).Ok);
    await restored.PumpAsync();Equal(Id("a"),restored.View().Transfer?.VideoId);
});
await Test("A skip click without transition confirmation does not complete the order",async()=>
{
    var (engine,bridge,_)=Create();await engine.RequestAsync(Link("a"));await engine.PumpAsync();engine.Observe(Snapshot(Id("a")));
    bridge.ConfirmSkip=false;await engine.SkipAsync(default);True(engine.View().Active is not null);
    engine.Observe(Snapshot(Id("y")));Equal(Id("a"),engine.View().Waiting.Single().Track.VideoId);
});
await Test("Snapshot arriving before skip acknowledgement cannot reinsert the skipped request",async()=>
{
    var (engine,bridge,_)=Create();await engine.RequestAsync(Link("a"));await engine.RequestAsync(Link("b"));
    await engine.PumpAsync();engine.Observe(Snapshot(Id("a")));await engine.PumpAsync();
    bridge.BeforeSkip=async()=>{engine.Observe(Snapshot(Id("b")));await engine.PumpAsync();};
    await engine.SkipAsync(default);
    Equal(Id("b"),engine.View().Active?.Request.Track.VideoId);
    engine.Observe(Snapshot(Id("b")));
    Equal(Id("b"),engine.View().Active?.Request.Track.VideoId);Equal(0,engine.View().Waiting.Length);
    Equal(2,bridge.Calls.Count(x=>x.Kind=="insert"));
});
await Test("Removing an active order prevents recovery and clear only clears waiting",async()=>
{
    var (engine,_,_)=Create();await engine.RequestAsync(Link("a"));await engine.PumpAsync();engine.Observe(Snapshot(Id("a")));
    await engine.RequestAsync(Link("b"));engine.Remove();True(engine.View().Active is not null);
    engine.Remove(engine.View().Active!.Request.Id);engine.Observe(Snapshot(Id("y")));
    Equal(0,engine.View().Waiting.Length);Equal<ActiveRequest?>(null,engine.View().Active);
});
await Test("Skip needs three distinct case-insensitive voters and resets on track change",async()=>
{
    var (engine,bridge,_)=Create();
    True((await engine.VoteSkipAsync("Alice")).Message.Contains("1/3"));
    True((await engine.VoteSkipAsync("ALICE")).Message.Contains("уже голосовали"));
    await engine.VoteSkipAsync("Bob");Equal(0,bridge.Calls.Count(x=>x.Kind=="skip"));
    Equal("Трек пропущен.",(await engine.VoteSkipAsync("Carol")).Message);
    await engine.VoteSkipAsync("Dave");Equal(1,bridge.Calls.Count(x=>x.Kind=="skip"));
    engine.Observe(Snapshot(Id("y")));Equal(0,engine.View().SkipVoteCount);
    True((await engine.VoteSkipAsync("Alice")).Message.Contains("1/3"));
});
await Test("Votes are ignored during pause and missing voter cannot bypass threshold",async()=>
{
    var (engine,bridge,_)=Create();engine.Observe(Snapshot(paused:true));await engine.VoteSkipAsync("viewer");Equal(0,engine.View().SkipVoteCount);
    engine.Observe(Snapshot());True(!(await engine.VoteSkipAsync(null)).Ok);True(!(await engine.VoteSkipAsync("$username")).Ok);Equal(0,bridge.Calls.Count);
});
await Test("Failed skip preserves votes and same viewer can retry",async()=>
{
    var (engine,bridge,_)=Create();engine.Configure(new(SkipVotes:1));bridge.SkipFailure=true;
    True(!(await engine.VoteSkipAsync("viewer")).Ok);Equal(1,engine.View().SkipVoteCount);
    bridge.SkipFailure=false;True((await engine.VoteSkipAsync("viewer")).Ok);Equal(2,bridge.Calls.Count(x=>x.Kind=="skip"));
});
await Test("Direct panel skip does not require votes and limits persist",async()=>
{
    var (engine,bridge,store)=Create();True(engine.Configure(new(SkipVotes:5)).Ok);True(!engine.Configure(new(SkipVotes:0)).Ok);
    await engine.SkipAsync(default);Equal(1,bridge.Calls.Count(x=>x.Kind=="skip"));Equal(5,new QueueEngine(store,bridge).View().Limits.SkipVotes);
});
await Test("Cancelled transferred order survives restart only as a pending removal",async()=>
{
    var (engine,bridge,store)=Create();await engine.RequestAsync(Link("a"));await engine.PumpAsync();
    engine.Remove(engine.View().Waiting.Single().Id);Equal(0,engine.View().Waiting.Length);Equal(1,engine.View().Removals!.Length);
    var restored=new QueueEngine(store,bridge);restored.Observe(Snapshot(upcoming:[Id("a")]));
    True(!(await restored.RequestAsync(Link("a"))).Ok);await restored.PumpAsync();
    Equal(0,restored.View().Removals!.Length);Equal(0,restored.View().Waiting.Length);Equal(1,bridge.Calls.Count(x=>x.Kind=="insert"));Equal(1,bridge.Calls.Count(x=>x.Kind=="remove"));
});
await Test("Deleting waiting-only orders does not delete unrelated playlist entries",async()=>
{
    var (engine,bridge,_)=Create();await engine.RequestAsync(Link("a"));engine.Remove();await engine.PumpAsync();Equal(0,bridge.Calls.Count(x=>x.Kind=="remove"));
});
await Test("Deletion failure remains pending and cannot resurrect an active order",async()=>
{
    var (engine,bridge,store)=Create();await engine.RequestAsync(Link("a"));await engine.PumpAsync();engine.Observe(Snapshot(Id("a")));
    engine.Remove(engine.View().Active!.Request.Id);bridge.Uncertain=true;await engine.PumpAsync();
    Equal(1,engine.View().Removals!.Length);engine.Observe(Snapshot(Id("y")));Equal(0,engine.View().Waiting.Length);
    Equal(1,new QueueEngine(store,bridge).View().Removals!.Length);
});
Console.WriteLine($"PASS: {passed} scenarios");

async Task Test(string name, Func<Task> run) { await run(); passed++; Console.WriteLine("PASS "+name); }
static void True(bool value) { if(!value) throw new Exception("Expected true"); }
static void Equal<T>(T expected,T actual) { if(!EqualityComparer<T>.Default.Equals(expected,actual))throw new Exception($"Expected {expected}, got {actual}"); }
static string Id(string character)=>string.Concat(Enumerable.Repeat(character,11));
static string Link(string character)=>"https://music.youtube.com/watch?v="+Id(character);
static PlayerSnapshot Snapshot(string? id=null,bool paused=false,string[]? upcoming=null)=>new(VideoId:id??Id("x"),Title:"Title",Artist:"Artist",Playing:!paused,Paused:paused,PlaylistLoaded:true,QueueReadable:true,Upcoming:upcoming??[],SessionId:"tab1",CompletionProtocol:1);
static (QueueEngine,FakeBridge,MemoryStore) Create(){var bridge=new FakeBridge();var store=new MemoryStore();var engine=new QueueEngine(store,bridge);engine.Observe(Snapshot());return(engine,bridge,store);}
sealed class MemoryStore:IStateStore{private string json="{}";public SavedState Load()=>JsonSerializer.Deserialize<SavedState>(json)!;public void Save(SavedState state)=>json=JsonSerializer.Serialize(state);}
sealed class FakeBridge:IBrowserBridge{
 public bool SkipFailure;public bool ConfirmSkip=true;public Func<Task>? BeforeSkip;
 public bool Connected{get;set;}=true;public int Duration=100;public bool ValidationFailure;public bool Uncertain;public int ValidationDelay;
 public List<(string Kind,string Id)> Calls=[];
 public async Task<CommandResult> SendAsync(string kind,object payload,string? operationId=null,CancellationToken cancellation=default){
  var json=JsonSerializer.SerializeToElement(payload);var id=json.TryGetProperty("videoId",out var value)?value.GetString()!:"";Calls.Add((kind,id));
  if(kind=="validate" && ValidationDelay>0)await Task.Delay(ValidationDelay);
  if(kind=="skip"){
      if(SkipFailure)return new(false,"Skip failed");
      if(BeforeSkip is not null)await BeforeSkip();
      if(ConfirmSkip && json.TryGetProperty("requestId",out var requestId) && requestId.ValueKind==JsonValueKind.String)
          return new(true,Skipped:new(requestId.GetString()!,"tab1"));
      return new(true);
  }
  return kind=="validate"?ValidationFailure?new CommandResult(false,"Unavailable"):new(true,Track:new(id,id,"Artist",Duration)):new CommandResult(!Uncertain,Uncertain:Uncertain);
 }
}
