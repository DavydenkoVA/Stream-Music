namespace StreamMusic;

public sealed class QueueEngine
{
    private readonly object gate = new();
    private readonly SemaphoreSlim admission = new(1);
    private readonly IStateStore store;
    private readonly IBrowserBridge bridge;
    private readonly TimeProvider time;
    private readonly SavedState state;
    private PlayerSnapshot player = new();
    private DateTimeOffset seenAt = DateTimeOffset.MinValue;
    private string? problem;
    private int pumping;
    private bool skipping;
    private DateTimeOffset retryAt = DateTimeOffset.MinValue;

    public QueueEngine(IStateStore store, IBrowserBridge bridge, TimeProvider? time = null)
    {
        this.store = store; this.bridge = bridge; this.time = time ?? TimeProvider.System;
        state = store.Load();
        // Preserve orders from the old format, which dropped metadata at handoff.
        if (state.Transfer is { } legacy && !state.Waiting.Any(x => x.Id == legacy.RequestId))
            state.Waiting.Insert(0, new(legacy.RequestId, new(legacy.VideoId, "Сохранённый заказ", "", 0), time?.GetUtcNow() ?? DateTimeOffset.UtcNow));
        if (state.Active is null && state.PlayingRequestVideoId is { } playing)
            state.Active = new(new(Guid.NewGuid().ToString("N"), new(playing, "Сохранённый заказ", "", 0), this.time.GetUtcNow()), "");
        state.PlayingRequestVideoId = null;
        Save();
    }
    private bool Fresh => bridge.Connected && time.GetUtcNow() - seenAt < TimeSpan.FromSeconds(8);
    // An inserted external track can lose YTM's playlist metadata while the native queue remains.
    // Only our known playing request may continue the playlist session this way.
    private bool HasPlaylistContext => player.PlaylistLoaded ||
        (player.QueueReadable && state.Active?.Request.Track.VideoId == player.VideoId);
    public PanelState View()
    {
        lock (gate) return new(Fresh, Fresh ? player : new(), state.Waiting.ToArray(), state.Limits,
            state.Transfer, state.Events.ToArray(), problem, state.Active);
    }
    public void Disconnect() { lock (gate) seenAt = DateTimeOffset.MinValue; }
    public void Observe(PlayerSnapshot snapshot)
    {
        lock (gate)
        {
            player = snapshot; seenAt = time.GetUtcNow();
            if (snapshot.CompletionProtocol < 1)
            {
                problem = "Перезагрузите расширение Stream Music в chrome://extensions для учёта окончания заказов.";
                return;
            }
            if (state.Transfer?.Confirmed != false) problem = null;
            foreach (var fact in snapshot.Ended ?? [])
            {
                if (fact.SessionId != snapshot.SessionId || !state.PlaybackSessions.TryGetValue(fact.RequestId, out var session) || session != fact.SessionId) continue;
                var completed = state.Active?.Request.Id == fact.RequestId ? state.Active.Request : state.Waiting.FirstOrDefault(x => x.Id == fact.RequestId);
                if (completed is null) continue;
                state.Waiting.RemoveAll(x => x.Id == fact.RequestId);
                if (state.Active?.Request.Id == fact.RequestId) state.Active = null;
                if (state.Transfer?.RequestId == fact.RequestId) state.Transfer = null;
                state.PlaybackSessions.Remove(fact.RequestId);
                Event("Заказ завершён плеером: " + completed.Track.Title);
            }
            if (state.Active is { } active)
            {
                if (player.VideoId == active.Request.Track.VideoId && (player.Playing || player.Paused))
                {
                    state.Active = active with { SessionId = player.SessionId };
                    state.PlaybackSessions[active.Request.Id] = player.SessionId;
                }
                else if (!skipping && player.Playing && player.QueueReadable)
                {
                    if (!state.Waiting.Any(x => x.Id == active.Request.Id)) state.Waiting.Insert(0, active.Request);
                    state.Active = null;
                    if (state.Transfer?.Confirmed == true) state.Transfer = null;
                    Event("Нет подтверждения завершения; заказ возвращён первым: " + active.Request.Track.Title);
                }
            }
            var starting = state.Waiting.FirstOrDefault(x => x.Track.VideoId == player.VideoId);
            if (state.Active is null && starting is not null && player.Playing)
            {
                state.Waiting.Remove(starting);
                state.Active = new(starting, player.SessionId);
                state.PlaybackSessions[starting.Id] = player.SessionId;
                if (state.Transfer?.RequestId == starting.Id) state.Transfer = null;
                problem = null;
            }
            if (state.Transfer is { } transfer)
            {
                var queued = player.Upcoming?.Contains(transfer.VideoId) == true;
                if (queued && player.QueueReadable)
                {
                    state.Transfer = transfer with { Confirmed = true, SessionId = player.SessionId };
                    problem = null;
                }
                else if (player.QueueReadable && player.Playing && player.VideoId != transfer.VideoId
                    && (transfer.Confirmed || (transfer.SessionId.Length > 0 && transfer.SessionId != player.SessionId)))
                {
                    state.Transfer = null; problem = null;
                    Event("Переданный заказ отсутствует в плеере; сохранён для повторной передачи.");
                }
                else if (!transfer.Confirmed) problem = "Результат передачи неизвестен. Ожидаем сверки с вкладкой.";
            }
            Save();
        }
    }
    public async Task<Reply> RequestAsync(string? url, CancellationToken cancellation = default, string? requestedBy = null)
    {
        requestedBy = string.IsNullOrWhiteSpace(requestedBy) ? null : requestedBy.Trim();
        if (requestedBy is not null && (requestedBy.Length > 100 || requestedBy.Any(char.IsControl)))
            return new(false, "Ник должен содержать не более 100 символов и не содержать управляющих символов.");
        var id = VideoLink.Parse(url);
        if (id is null) return new(false, "Нужна ссылка на отдельный трек YouTube или YouTube Music.");
        // Reject overlapping validations promptly instead of exceeding Mix It Up's timeout.
        if (!await admission.WaitAsync(TimeSpan.FromSeconds(1), cancellation)) return new(false, "Проверяется другой заказ. Повторите через несколько секунд.");
        try
        {
            string session;
            lock (gate)
            {
                var rejection = CanAccept(id);
                if (rejection is not null) return rejection;
                session = player.SessionId;
            }
            var validation = await bridge.SendAsync("validate", new { videoId = id }, cancellation: cancellation);
            lock (gate)
            {
                if (cancellation.IsCancellationRequested) return new(false, "Запрос отменён, заказ не принят.");
                var rejection = CanAccept(id);
                if (rejection is not null) return rejection;
                if (session != player.SessionId) return new(false, "Подключённая вкладка изменилась. Повторите заказ.");
                if (!validation.Ok || validation.Track is null)
                    return new(false, string.IsNullOrWhiteSpace(validation.Error) ? "Не удалось проверить трек. Повторите запрос." : validation.Error);
                var track = validation.Track;
                if (track.VideoId != id || track.DurationSeconds <= 0 || track.DurationSeconds > state.Limits.MaxDurationSeconds)
                    return new(false, $"Трек недоступен или длиннее {state.Limits.MaxDurationSeconds / 60.0:g} мин.");
                state.Waiting.Add(new(Guid.NewGuid().ToString("N"), track, time.GetUtcNow(), requestedBy));
                Save();
                return new(true, $"Добавлено: {track.Title}. В ожидании: {state.Waiting.Count}.");
            }
        }
        finally { admission.Release(); }
    }
    private Reply? CanAccept(string id)
    {
        if (!Fresh || !HasPlaylistContext || !(player.Playing || player.Paused))
            return new(false, "Заказы музыки сейчас недоступны. Попробуйте позже.");
        if (state.Waiting.Any(x => x.Track.VideoId == id) || state.Transfer?.VideoId == id || state.Active?.Request.Track.VideoId == id)
            return new(false, "Этот трек уже заказан.");
        if (state.Waiting.Count >= state.Limits.QueueLimit) return new(false, "Очередь заполнена.");
        return null;
    }
    public async Task PumpAsync(CancellationToken cancellation = default)
    {
        if (Interlocked.Exchange(ref pumping, 1) != 0) return;
        try
        {
            ActiveRequest? active;
            lock (gate)
            {
                if (skipping || player.CompletionProtocol < 1) return;
                active = Fresh && player.Playing ? state.Active : null;
            }
            if (active is not null)
            {
                var tracking = await bridge.SendAsync("watch", new { requestId = active.Request.Id, videoId = active.Request.Track.VideoId }, cancellation: cancellation);
                lock (gate) if (!tracking.Ok && state.Transfer is null) problem = "Не удалось включить наблюдение за окончанием: " + tracking.Error;
            }
            Transfer transfer;
            lock (gate)
            {
                if (skipping || !Fresh || !player.Playing || !HasPlaylistContext || state.Transfer is not null || state.Waiting.Count == 0 || time.GetUtcNow() < retryAt) return;
                var first = state.Waiting[0];
                if (player.Upcoming?.Contains(first.Track.VideoId) == true)
                {
                    state.Transfer = new(first.Id, first.Track.VideoId, player.VideoId, Guid.NewGuid().ToString("N"), true, player.SessionId);
                    Save(); return;
                }
                transfer = new(first.Id, first.Track.VideoId, player.VideoId, Guid.NewGuid().ToString("N"), SessionId:player.SessionId);
                state.Transfer = transfer;
                Save(); // Persist before issuing a command: never blindly retry after a crash.
            }
            var result = await bridge.SendAsync("insert", new { videoId = transfer.VideoId, baselineVideoId = transfer.BaselineVideoId }, transfer.OperationId, cancellation);
            lock (gate)
            {
                if (state.Transfer?.OperationId != transfer.OperationId) return;
                if (result.Ok) ConfirmTransfer(state.Transfer);
                else if (result.Uncertain)
                { problem = "Результат передачи неизвестен. Ожидаем сверки с вкладкой."; Event(problem); Save(); }
                else
                {
                    // A definite pre-insertion failure is safe to retry; pause and rate-limit retries.
                    problem = result.Error;
                    Event("Передача остановлена: " + result.Error);
                    state.Transfer = null;
                    retryAt = time.GetUtcNow().AddSeconds(15);
                    Save();
                }
            }
        }
        finally { Volatile.Write(ref pumping, 0); }
    }
    private void ConfirmTransfer(Transfer transfer)
    {
        state.Transfer = transfer with { Confirmed = true };
        problem = null; Save();
    }
    public Reply Remove(string? id = null)
    {
        lock (gate)
        {
            if (id is null) state.Waiting.Clear(); else state.Waiting.RemoveAll(x => x.Id == id);
            foreach (var trackedId in state.PlaybackSessions.Keys.ToArray())
                if (trackedId == id || (id is null && trackedId != state.Active?.Request.Id)) state.PlaybackSessions.Remove(trackedId);
            if (id is null || state.Transfer?.RequestId == id) state.Transfer = null;
            if (id is not null && state.Active?.Request.Id == id) state.Active = null;
            Save(); return new(true, "Очередь ожидания обновлена.");
        }
    }
    public Reply ResolveTransfer(bool delivered)
    {
        lock (gate)
        {
            if (state.Transfer is not { Confirmed: false } pending) return new(false, "Нет неопределённой передачи.");
            if (delivered) ConfirmTransfer(pending);
            else state.Transfer = null;
            problem = null;
            Event(delivered ? "Стример подтвердил вставку; заказ ожидает воспроизведения." : "Стример подтвердил отсутствие заказа в плеере; разрешена повторная передача.");
            Save(); return new(true, "Состояние передачи обновлено.");
        }
    }
    public Reply Configure(Limits limits)
    {
        if (limits.QueueLimit is < 1 or > 1000 || limits.MaxDurationSeconds is < 1 or > 86400)
            return new(false, "Лимит очереди: 1–1000; длительность: 1–86400 секунд.");
        lock (gate) { state.Limits = limits; Save(); }
        return new(true, "Настройки сохранены.");
    }
    public string Song()
    {
        lock (gate) return Fresh && player.Playing && player.VideoId.Length == 11
            ? $"{player.Title} — {player.Artist} https://music.youtube.com/watch?v={player.VideoId}"
            : "Сейчас ничего не играет";
    }
    public async Task<Reply> SkipAsync(CancellationToken cancellation)
    {
        ActiveRequest? active; string videoId; string session;
        lock (gate)
        {
            if (!Fresh || !player.Playing) return new(true, "");
            if (skipping) return new(false, "Предыдущий пропуск ещё выполняется.");
            skipping = true;
            active = state.Active; videoId = player.VideoId; session = player.SessionId;
        }
        CommandResult result;
        try { result = await bridge.SendAsync("skip", new { videoId, requestId = active?.Request.Id }, cancellation: cancellation); }
        catch { lock (gate) skipping = false; throw; }
        lock (gate)
        {
            skipping = false;
            if (result.Ok && active is not null && result.Skipped is { } fact && fact.RequestId == active.Request.Id && fact.SessionId == session)
            {
                if (state.Active?.Request.Id == active.Request.Id) state.Active = null;
                state.Waiting.RemoveAll(x => x.Id == active.Request.Id);
                state.PlaybackSessions.Remove(active.Request.Id);
                if (state.Transfer?.RequestId == active.Request.Id) state.Transfer = null;
                Event("Заказ пропущен командой: " + active.Request.Track.Title); Save();
            }
        }
        return new(result.Ok, result.Ok ? "Трек пропущен." : result.Error);
    }
    private void Event(string message)
    {
        state.Events.Insert(0, $"{time.GetUtcNow():O} {message}");
        if (state.Events.Count > 30) state.Events.RemoveRange(30, state.Events.Count - 30);
    }
    private void Save() => store.Save(state);
}
