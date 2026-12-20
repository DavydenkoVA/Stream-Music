const $ = id => document.getElementById(id);
let key = '', settingsLoaded = false, lastQueue = '';
function message(value) { $('message').textContent = value; }
async function api(path, method = 'GET', body, text = false) {
  const response = await fetch(path, {method, headers: {'X-Api-Key': key, 'Content-Type': text ? 'text/plain' : 'application/json'}, body: body === undefined ? undefined : text ? body : JSON.stringify(body)});
  if (!response.ok) throw new Error(`Ошибка приложения: ${response.status}`);
  return text ? response.text() : response.json();
}
function safeCover(url) { try { const u = new URL(url); return u.protocol === 'https:' && (u.hostname === 'i.ytimg.com' || u.hostname.endsWith('.googleusercontent.com') || u.hostname.endsWith('.ggpht.com')); } catch { return false; } }
async function refresh() {
  try {
    const s = await api('/api/state');
    $('connection').textContent = s.connected ? 'Вкладка подключена' : 'Вкладка не подключена';
    $('connection').classList.toggle('online', s.connected);
    $('selectedTab').textContent = s.connected && s.player.tabId != null
      ? `Подключена вкладка: ${s.player.tabTitle || 'YouTube Music'} (ID ${s.player.tabId}). Расширение: ${s.player.adapterVersion || 'старая версия — перезагрузите расширение'}. Переключить — в расширении Chrome.`
      : 'Ожидание вкладки YouTube Music. Выбор вкладки доступен в расширении Chrome.';
    $('selectedTab').title = s.player.tabUrl || '';
    $('playback').textContent = s.player.playing ? 'СЕЙЧАС ИГРАЕТ' : s.player.paused ? 'ПАУЗА' : 'ОЖИДАНИЕ ПЛЕЙЛИСТА';
    $('skipNow').disabled = !s.connected || !s.player.playing;
    $('voteCount').textContent = `Голосов за пропуск: ${s.skipVoteCount ?? 0}/${s.limits.skipVotes ?? 3}`;
    $('pendingRemovals').replaceChildren(...(s.removals ?? []).map(value => {
      const p = document.createElement('p');
      p.textContent = `${value.request.track.title} — удаление из YouTube ожидает ${s.connected ? 'подтверждения' : 'подключения'}`;
      return p;
    }));
    $('title').textContent = s.player.title || 'Запустите плейлист в YouTube Music';
    $('artist').textContent = s.player.artist || s.player.error || '';
    if (safeCover(s.player.thumbnail)) $('cover').src = s.player.thumbnail; else $('cover').removeAttribute('src');
    $('count').textContent = `${s.waiting.length} / ${s.limits.queueLimit}`;
    $('empty').hidden = s.waiting.length > 0 || !!s.active;
    $('handoff').textContent = s.transfer ? `Передача: https://music.youtube.com/watch?v=${s.transfer.videoId} ${s.transfer.confirmed ? '— уже в плеере' : '— ожидает подтверждения'}` : '';
    $('problemBox').hidden = !s.problem;
    $('problem').textContent = s.problem || '';
    $('delivered').hidden = $('retry').hidden = !s.transfer || s.transfer.confirmed;
    if (!settingsLoaded) { $('limit').value = s.limits.queueLimit; $('duration').value = s.limits.maxDurationSeconds / 60; $('skipVotes').value = s.limits.skipVotes ?? 3; settingsLoaded = true; }
    const transferringId = s.transfer?.requestId;
    const signature = JSON.stringify([s.waiting, s.active, s.transfer]);
    if (signature !== lastQueue) {
      lastQueue = signature; $('queue').replaceChildren();
      const orders = [...(s.active ? [s.active.request] : []), ...s.waiting];
      for (const [index, item] of orders.entries()) {
        const isActive = item.id === s.active?.request.id;
        const waitingIndex = index - (s.active ? 1 : 0);
        const li = document.createElement('li'); li.className = 'queue-card'; li.dataset.requestId = item.id;
        const artwork = document.createElement('div'); artwork.className = 'queue-artwork';
        const placeholder = document.createElement('span'); placeholder.className = 'queue-artwork-placeholder'; placeholder.textContent = '♫'; placeholder.setAttribute('aria-hidden','true');
        const image = document.createElement('img'); image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
        const fallback = /^[a-zA-Z0-9_-]{11}$/.test(item.track.videoId) ? `https://i.ytimg.com/vi/${item.track.videoId}/hqdefault.jpg` : '';
        image.onerror = () => { if (fallback && image.getAttribute('src') !== fallback) image.src = fallback; else image.removeAttribute('src'); };
        const thumbnail = safeCover(item.track.thumbnail) ? item.track.thumbnail : fallback;
        if (thumbnail) image.src = thumbnail;
        const position = document.createElement('span'); position.className = 'queue-position'; position.textContent = isActive ? '▶' : String(waitingIndex+1); position.setAttribute('aria-label',isActive ? 'Играющий заказ' : `Место в очереди: ${waitingIndex+1}`);
        artwork.append(placeholder,image,position);
        const info = document.createElement('div'); info.className = 'queue-info';
        const title = document.createElement('h3'); title.className = 'queue-title'; title.textContent = item.track.title; title.title = item.track.title;
        const artist = document.createElement('p'); artist.className = 'queue-artist'; artist.textContent = item.track.artist || 'Исполнитель не указан'; artist.title = item.track.artist;
        const details = document.createElement('div'); details.className = 'queue-details';
        const duration = document.createElement('span'); duration.className = 'queue-duration'; duration.textContent = `${Math.floor(item.track.durationSeconds / 60)}:${String(item.track.durationSeconds % 60).padStart(2,'0')}`;
        const status = document.createElement('span'); status.className = 'queue-status'; status.textContent = isActive ? 'Играет' : item.id === transferringId ? (s.transfer.confirmed ? 'В очереди YouTube' : 'Передаётся') : waitingIndex === 0 ? 'Следующий' : 'Ожидает';
        status.title = isActive ? 'Ожидает подтверждённого окончания или пропуска' : item.id === transferringId ? 'Занимает лимит ожидания до начала воспроизведения' : status.textContent;
        details.append(duration,status); info.append(title,artist,details);
        if (item.requestedBy) {
          const requester = document.createElement('span'); requester.className = 'queue-requester';
          requester.textContent = item.requestedBy; requester.title = `Заказал: ${item.requestedBy}`;
          requester.setAttribute('aria-label',`Заказал: ${item.requestedBy}`);
          details.append(requester);
        }
        const button = document.createElement('button'); button.className = 'queue-remove'; button.type = 'button'; button.textContent = 'Удалить';
        button.setAttribute('aria-label',`Удалить из ожидания: ${item.track.title}`);
        button.disabled = false;
        button.title = 'Отменить заказ, удалить из очереди YouTube или пропустить, если играет.';
        button.onclick = async () => {
          button.disabled = true;
          try { await action(() => api(`/api/queue/${encodeURIComponent(item.id)}`, 'DELETE')); }
          finally { if (button.isConnected) button.disabled = false; }
        };
        li.append(artwork,info,button); $('queue').append(li);
      }
    }
    $('events').replaceChildren(...s.events.map(value => { const li = document.createElement('li'); li.textContent = value; return li; }));
  } catch { $('connection').textContent = 'Приложение недоступно'; $('connection').classList.remove('online'); }
}
async function action(fn) { try { const result = await fn(); message(typeof result === 'string' ? result : result.message); await refresh(); } catch (e) { message(e.message); } }
$('skipNow').onclick = () => action(() => api('/api/player/skip','POST',undefined,true));
$('clear').onclick = () => { if (confirm('Удалить все ожидающие заказы, включая переданный в очередь YouTube?')) action(() => api('/api/queue','DELETE')); };
$('settings').onsubmit = e => { e.preventDefault(); action(() => api('/api/settings','PUT',{queueLimit:Number($('limit').value), maxDurationSeconds:Math.round(Number($('duration').value)*60),skipVotes:Number($('skipVotes').value)})); };
$('request').onsubmit = e => {
  e.preventDefault();
  const user = $('requestUser').value.trim();
  const query = user ? '?' + new URLSearchParams({user}) : '';
  action(() => api('/api/request'+query,'POST',$('url').value,true));
};
for (const [id, delivered] of [['delivered',true],['retry',false]]) $(id).onclick = () => { if (confirm(delivered ? 'Подтвердить, что заказ вставлен в YouTube? Он останется в ожидании до начала.' : 'Вы проверили, что заказ отсутствует в очереди YouTube Music?')) action(() => api('/api/resolve','POST',{delivered})); };
$('copyKey').onclick = () => action(async () => { await navigator.clipboard.writeText(key); return 'Ключ скопирован.'; });
$('copyOverlay').onclick = () => action(async () => { await navigator.clipboard.writeText($('overlay').value); return 'URL виджета скопирован.'; });
try { const setup = await api('/api/setup'); key = setup.apiKey; $('key').value = key; $('overlay').value = setup.widgetUrl; } catch(e) { message(e.message); }
await refresh(); setInterval(refresh, 1500);
