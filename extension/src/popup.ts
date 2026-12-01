declare const chrome: any;
const key = document.getElementById('key') as HTMLInputElement;
const status = document.getElementById('status')!;
const current = document.getElementById('current')!;
const tabs = document.getElementById('tabs') as HTMLSelectElement;
const message = document.getElementById('message')!;
let signature = '';
key.value = (await chrome.storage.local.get('apiKey')).apiKey ?? '';
async function refresh() {
  try {
    const state = await chrome.runtime.sendMessage({kind:'status'});
    if (state.error) throw Error(state.error);
    status.textContent = state.connected ? 'Приложение подключено' : 'Нет связи с приложением';
    const selected = state.tabs.find((tab: any) => tab.id === state.activeTab);
    current.textContent = selected ? `Выбрана: ${selected.title} · окно ${selected.windowId}, вкладка ${selected.index + 1} (ID ${selected.id})` : 'Откройте YouTube Music — вкладка подключится автоматически.';
    current.title = selected?.url ?? '';
    (document.getElementById('focus') as HTMLButtonElement).disabled = !selected;
    (document.getElementById('select') as HTMLButtonElement).disabled = state.tabs.length === 0;
    const nextSignature = JSON.stringify(state.tabs);
    if (nextSignature !== signature) {
      const previous = tabs.value;
      tabs.replaceChildren(...state.tabs.map((tab: any) => {
        const option = document.createElement('option'); option.value = String(tab.id);
        option.textContent = `${tab.selected ? '✓ ' : ''}${tab.title} — окно ${tab.windowId}, №${tab.index+1} (ID ${tab.id})`;
        return option;
      }));
      tabs.value = state.tabs.some((tab: any) => String(tab.id) === previous) ? previous : String(state.activeTab ?? '');
      signature = nextSignature;
    }
  } catch (error) { status.textContent = String(error); }
}
document.getElementById('select')!.onclick = async () => {
  try {
    const result = await chrome.runtime.sendMessage({kind:'select',key:key.value.trim(),tabId:Number(tabs.value)});
    message.textContent = result.ok ? 'Вкладка выбрана. Соединение устанавливается…' : result.error;
    await refresh();
  } catch(error) { message.textContent = String(error); }
};
document.getElementById('focus')!.onclick = async () => {
  try { const result = await chrome.runtime.sendMessage({kind:'focus'}); if (!result.ok) message.textContent = result.error; }
  catch(error) { message.textContent = String(error); }
};
await refresh();setInterval(refresh,1500);
