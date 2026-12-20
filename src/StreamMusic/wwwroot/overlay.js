const card = document.getElementById('card');
const cover = document.getElementById('cover');
const title = document.getElementById('title');
const titleText = document.getElementById('titleText');
let scrollAnimation, scrollSignature = '';
function scrollTitle() {
  const distance = Math.max(0, titleText.scrollWidth - title.clientWidth);
  const signature = `${titleText.textContent}:${distance}:${card.hidden}`;
  if (signature === scrollSignature) return;
  scrollSignature = signature;
  scrollAnimation?.cancel();
  if (card.hidden || distance < 1) return;
  const travel = distance / 40 * 1000;
  const duration = 1000 + travel + 2000 + travel;
  scrollAnimation = titleText.animate([
    {transform:'translateX(0)',offset:0},
    {transform:'translateX(0)',offset:1000/duration},
    {transform:`translateX(-${distance}px)`,offset:(1000+travel)/duration},
    {transform:`translateX(-${distance}px)`,offset:(1000+travel+2000)/duration},
    {transform:'translateX(0)',offset:1}
  ],{duration,iterations:Infinity,easing:'linear'});
}
new ResizeObserver(scrollTitle).observe(title);
document.fonts.ready.then(scrollTitle);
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
    if (titleText.textContent !== state.player.title) titleText.textContent = state.player.title;
    scrollTitle();
    document.getElementById('artist').textContent = state.player.artist;
    const url = state.artworkUrl;
    if (typeof url === 'string' && /^\/api\/artwork\/[a-zA-Z0-9_-]{11}$/.test(url)) {
      if (cover.getAttribute('src') !== url && Date.now() >= retryAt) cover.setAttribute('src',url);
    } else cover.removeAttribute('src');
  } catch { card.hidden = true; }
  finally { busy = false; }
}
update();setInterval(update,700);
