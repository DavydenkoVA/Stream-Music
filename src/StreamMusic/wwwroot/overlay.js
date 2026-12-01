const card = document.getElementById('card');
const cover = document.getElementById('cover');
let busy = false;
let retryAt = 0;
cover.onerror = () => { cover.removeAttribute('src'); retryAt = Date.now() + 3000; };
async function update() {
  if (busy) return;
  busy = true;
  try {
    const response = await fetch('/api/now',{cache:'no-store'});
    if (!response.ok) throw Error('Application unavailable');
    const state = await response.json();
    card.hidden = !state.visible;
    document.getElementById('title').textContent = state.player.title;
    document.getElementById('artist').textContent = state.player.artist;
    const url = state.artworkUrl;
    if (typeof url === 'string' && /^\/api\/artwork\/[a-zA-Z0-9_-]{11}$/.test(url)) {
      if (cover.getAttribute('src') !== url && Date.now() >= retryAt) cover.setAttribute('src',url);
    } else cover.removeAttribute('src');
  } catch { card.hidden = true; }
  finally { busy = false; }
}
update();setInterval(update,700);
