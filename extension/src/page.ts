// Executed in Chrome's MAIN world. No credentials or backend access are exposed here.
// This adapter uses private YTM page interfaces: integration tests on the live site are mandatory.
export async function pageCommand(kind: string, payload: any = {}, operationId = ''): Promise<any> {
  const root = window as any;
  const session = root.__streamMusicSession ??= crypto.randomUUID();
  const receipts: Map<string, any> = root.__streamMusicReceipts ??= new Map();
  const app: any = document.querySelector('ytmusic-app');
  const player: any = document.querySelector('#movie_player');
  const queue: any = document.querySelector('ytmusic-player-queue #queue') ?? document.querySelector('#queue');
  const store = queue?.queue?.store?.store;
  const unwrap = (item: any) => item?.playlistPanelVideoRenderer ?? item?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
  const text = (value: any): string => value?.simpleText ?? value?.runs?.map((r: any) => r.text).join('') ?? '';
  const items = (): any[] => store?.getState?.()?.queue?.items ?? queue?.queue?.getItems?.() ?? [];
  const queueView = () => {
    const list = items().map(unwrap).filter(Boolean);
    const selected = list.findIndex((entry: any) => entry.selected);
    return {readable: !!store && selected >= 0, upcoming: selected >= 0 ? list.slice(selected + 1, selected + 257).map((entry: any) => entry.videoId).filter(Boolean) : []};
  };
  const current = () => player?.getVideoData?.()?.video_id ?? '';
  const facts: any[] = root.__streamMusicEnded ??= [];
  const media = document.querySelector<HTMLVideoElement>('#movie_player video') ?? document.querySelector<HTMLVideoElement>('video');
  if (media && root.__streamMusicMedia !== media) {
    root.__streamMusicMedia = media;
    media.addEventListener('ended', () => {
      const watched = root.__streamMusicWatched;
      if (root.__streamMusicMedia !== media || !media.ended || !watched || current() !== watched.videoId || player?.getVideoData?.()?.is_ad === true) return;
      if (!facts.some(x => x.requestId === watched.requestId)) facts.push({requestId:watched.requestId,sessionId:session});
      if (facts.length > 100) facts.shift();
      root.__streamMusicWatched = null;
    });
    media.addEventListener('emptied', () => { root.__streamMusicWatched = null; });
  }
  const playing = () => player?.getPlayerState?.() === 1 && player?.getVideoData?.()?.is_ad !== true;
  const fail = (error: string, uncertain = false) => ({ok:false, error, uncertain});
  if (kind === 'snapshot') {
    const data = player?.getVideoData?.() ?? {};
    const response = player?.getPlayerResponse?.() ?? {};
    const thumbnails = response.videoDetails?.thumbnail?.thumbnails ?? [];
    const view = queueView();
    const playlistId = player?.getPlaylistId?.() || store?.getState?.()?.queue?.playlistId
      || new URLSearchParams(location.search).get('list') || '';
    const playerState = player?.getPlayerState?.();
    return {videoId:current(), title:data.title ?? '', artist:data.author ?? '',
      thumbnail:thumbnails.at(-1)?.url ?? (current() ? `https://i.ytimg.com/vi/${current()}/hqdefault.jpg` : ''),
      playing:playing(), paused:playerState === 2, playlistLoaded:!!playlistId && !!current() && [1,2,3].includes(playerState),
      queueReadable:view.readable, upcoming:view.upcoming, sessionId:session, ended:[...facts], completionProtocol:1,
      error:!player ? 'Плеер не найден' : !store ? 'Очередь YouTube Music пока недоступна' : ''};
  }
  if (!player || !app?.networkManager?.fetch) return fail('Откройте YouTube Music и запустите плейлист.');
  if (kind === 'watch') {
    if (!media || current() !== payload.videoId || !playing()) return fail('Заказ пока не воспроизводится.');
    root.__streamMusicWatched = {requestId:payload.requestId,videoId:payload.videoId};
    return {ok:true};
  }
  if (kind === 'skip') {
    if (!playing()) return {ok:true};
    if (payload.videoId && current() !== payload.videoId) return fail('Трек уже изменился; повторите пропуск.');
    const previous = current();
    const next = document.querySelector<HTMLButtonElement>('.next-button.ytmusic-player-bar');
    if (!next || next.disabled || next.getAttribute('aria-disabled') === 'true') return fail('Следующий трек недоступен.');
    next.click();
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (current() !== previous && current()) return {ok:true,skipped:payload.requestId ? {requestId:payload.requestId,sessionId:session} : null};
    }
    return fail('Переход после пропуска не подтверждён.');
  }
  const videoId = payload.videoId;
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId ?? '')) return fail('Некорректная ссылка.');
  const deadline = Date.now() + 4500;
  const request = async (endpoint: string, body: any) => {
    let timer: ReturnType<typeof setTimeout>;
    try {
      const result = await Promise.race([
        app.networkManager.fetch(endpoint, body),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Проверка не завершилась. Повторите запрос.')), Math.max(1, deadline - Date.now())); })
      ]);
      return (result as any)?.data ?? result;
    } finally { clearTimeout(timer!); }
  };
  if (kind === 'validate') {
    try {
      const response = await request('/player', {videoId});
      const details = response?.videoDetails;
      if (response?.playabilityStatus?.status !== 'OK' || !details || details.videoId !== videoId)
        return fail(response?.playabilityStatus?.reason ?? 'Трек недоступен в YouTube Music.');
      const durationSeconds = Number(details.lengthSeconds);
      if (details.isLiveContent || response?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails || !Number.isInteger(durationSeconds) || durationSeconds <= 0)
        return fail('Эфиры и треки без известной длительности не принимаются.');
      const queued = await request('/music/get_queue', {videoIds:[videoId]});
      const renderer = unwrap(queued?.queueDatas?.[0]?.content);
      if (!renderer || renderer.videoId !== videoId || renderer.isPlayable === false) return fail('Трек нельзя добавить в YouTube Music.');
      return {ok:true, track:{videoId, title:details.title || text(renderer.title), artist:details.author || text(renderer.longBylineText), durationSeconds,
        thumbnail:details.thumbnail?.thumbnails?.at(-1)?.url ?? ''}};
    } catch (error) { return fail(error instanceof Error ? error.message : 'Не удалось проверить трек.'); }
  }
  if (kind === 'insert') {
    if (receipts.has(operationId)) return receipts.get(operationId);
    if (!operationId || !store || typeof queue.dispatch !== 'function') return fail('Интерфейс очереди YouTube Music изменился.');
    let dispatched = false;
    try {
      if (!playing() || current() !== payload.baselineVideoId) return fail('Текущий трек изменился или поставлен на паузу.');
      const result = await request('/music/get_queue', {videoIds:[videoId], queueInsertPosition:'INSERT_AFTER_CURRENT_VIDEO', queueContextParams:store.getState().queue.queueContextParams});
      const content = result?.queueDatas?.map((entry: any) => entry.content).filter((entry: any) => unwrap(entry)?.videoId === videoId);
      if (!content?.length) return fail('YouTube Music не вернул заказанный трек.');
      const state = store.getState().queue;
      const selected = state.items.findIndex((entry: any) => unwrap(entry)?.selected);
      if (selected < 0 || !playing() || current() !== payload.baselineVideoId || Date.now() >= deadline)
        return fail('Плеер изменился во время передачи.');
      // Insert at the selected item's successor; do not rebuild or toggle the native playlist.
      const uncertain = fail('Ожидается подтверждение вставки.', true);
      receipts.set(operationId, uncertain);
      dispatched = true;
      queue.dispatch({type:'ADD_ITEMS', payload:{index:selected + 1, items:content, nextQueueItemId:state.nextQueueItemId,
        shouldAssignIds:true, shuffleEnabled:state.shuffleEnabled ?? false}});
      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 80));
        if (queueView().upcoming[0] === videoId || current() === videoId) {
          const success = {ok:true}; receipts.set(operationId, success);
          if (receipts.size > 200) receipts.delete(receipts.keys().next().value);
          return success;
        }
      }
      return uncertain;
    } catch (error) {
      const result = fail(error instanceof Error ? error.message : 'Передача не подтверждена.', dispatched);
      if (dispatched) receipts.set(operationId, result);
      return result;
    }
  }
  return fail('Неизвестная команда.');
}
