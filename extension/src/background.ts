import { pageCommand } from './page.js';
import { fetchArtwork } from './artwork.js';
declare const chrome: any;
let socket: WebSocket | null = null;
let activeTab: number | null = null;
let apiKey = '';
let polling = false;
let generation = 0;
let activeCommands = 0;
let tabChanges: Promise<any> = Promise.resolve();
let artworkBusy = false;
let artworkSent = '';
let artworkRetryAt = 0;
let artworkCache: {url:string,base64:string} | null = null;
async function sendArtwork(snapshot: any, connection: WebSocket, selectedGeneration: number) {
  const identity = `${snapshot.sessionId}:${snapshot.videoId}:${snapshot.thumbnail}`;
  if (!snapshot.thumbnail || !snapshot.videoId || artworkBusy || identity === artworkSent || Date.now() < artworkRetryAt) return;
  artworkBusy = true;
  try {
    if (artworkCache?.url !== snapshot.thumbnail) artworkCache = {url:snapshot.thumbnail,base64:await fetchArtwork(snapshot.thumbnail)};
    if (connection !== socket || connection.readyState !== WebSocket.OPEN || generation !== selectedGeneration) return;
    connection.send(JSON.stringify({kind:'artwork',payload:{videoId:snapshot.videoId,sessionId:snapshot.sessionId,base64:artworkCache.base64}}));
    artworkSent = identity; artworkRetryAt = 0;
  } catch { artworkRetryAt = Date.now() + 10000; }
  finally { artworkBusy = false; }
}
const base = 'ws://127.0.0.1:17845/bridge';

async function musicTabs() {
  const tabs = await chrome.tabs.query({url:'https://music.youtube.com/*'});
  return tabs.sort((a: any,b: any) => a.windowId - b.windowId || a.index - b.index);
}
function serializeTabChange(action: () => Promise<any>) {
  const result = tabChanges.then(action);
  tabChanges = result.catch(() => {});
  return result;
}
async function chooseTab(tabId: number | null) {
  if (activeTab === tabId) return;
  generation++; socket?.close(); socket = null;
  activeTab = tabId;
  if (tabId === null) await chrome.storage.session.remove('activeTab');
  else await chrome.storage.session.set({activeTab:tabId});
  await chrome.action.setBadgeText({text:tabId === null ? '' : '…'});
}
async function refreshTabs() {
  return serializeTabChange(async () => {
    if (activeCommands > 0) return;
    const tabs = await musicTabs();
    if (!tabs.some((tab: any) => tab.id === activeTab)) await chooseTab(tabs[0]?.id ?? null);
    const chosen = tabs.find((tab: any) => tab.id === activeTab);
    await chrome.action.setTitle({title:chosen ? `Stream Music — ${chosen.title || 'YouTube Music'} (вкладка ${chosen.id})` : 'Stream Music — ожидает вкладку YouTube Music'});
  });
}
async function maintainConnection() { await initialization; await refreshTabs(); await connect(); await poll(); }

async function execute(kind: string, payload: any = {}, id = '') {
  if (activeTab === null) throw Error('Вкладка не выбрана');
  const selectedTab = activeTab;
  const selectedGeneration = generation;
  const tab = await chrome.tabs.get(selectedTab);
  if (!tab.url?.startsWith('https://music.youtube.com/')) throw Error('Вкладка YouTube Music закрыта');
  if (generation !== selectedGeneration) throw Error('Подключённая вкладка изменилась');
  const results = await chrome.scripting.executeScript({target:{tabId:selectedTab}, world:'MAIN', func:pageCommand, args:[kind,payload,id]});
  if (!results?.[0]?.result) throw Error('Не удалось получить ответ от страницы');
  return results[0].result;
}
async function poll() {
  if (polling || socket?.readyState !== WebSocket.OPEN) return;
  polling = true;
  const connection = socket;
  try {
    const snapshot = await execute('snapshot');
    const tab = activeTab === null ? null : await chrome.tabs.get(activeTab);
    snapshot.tabId = tab?.id ?? null; snapshot.tabTitle = tab?.title ?? ''; snapshot.tabUrl = tab?.url ?? '';
    if (connection === socket && connection.readyState === WebSocket.OPEN) {
      connection.send(JSON.stringify({kind:'snapshot',payload:snapshot}));
      void sendArtwork(snapshot,connection,generation);
    }
  } catch (error) {
    if (connection === socket && connection.readyState === WebSocket.OPEN) connection.send(JSON.stringify({kind:'snapshot',payload:{sessionId:'',error:String(error)}}));
  } finally { polling = false; }
}
async function connect() {
  if (!apiKey || activeTab === null || socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return;
  const localGeneration = generation;
  const connection = new WebSocket(`${base}?key=${encodeURIComponent(apiKey)}`);
  socket = connection;
  connection.onopen = () => { artworkSent = ''; artworkRetryAt = 0; chrome.action.setBadgeText({text:'ON'}); poll(); };
  connection.onclose = () => {
    if (socket === connection) { socket = null; chrome.action.setBadgeText({text:'…'}); }
  };
  connection.onerror = () => connection.close();
  connection.onmessage = async event => {
    let command: any;
    let counted = false;
    try {
      command = JSON.parse(event.data);
      if (!['validate','insert','skip','watch','remove'].includes(command.kind) || typeof command.id !== 'string') return;
      if (localGeneration !== generation) return;
      activeCommands++; counted = true;
      let result;
      const storageKey = `operation:${command.id}`;
      if (command.kind === 'insert') {
        const previous = (await chrome.storage.local.get(storageKey))[storageKey];
        if (previous) result = previous;
        else {
          await chrome.storage.local.set({[storageKey]:{ok:false,uncertain:true,error:'Операция уже отправлена; нужна сверка.'}});
          result = await execute(command.kind,command.payload,command.id);
          await chrome.storage.local.set({[storageKey]:result});
          const all = await chrome.storage.local.get(null);
          const operations = Object.keys(all).filter(k => k.startsWith('operation:'));
          if (operations.length > 200) await chrome.storage.local.remove(operations.slice(0, operations.length - 200));
        }
      } else result = await execute(command.kind,command.payload,command.id);
      if (connection.readyState === WebSocket.OPEN) connection.send(JSON.stringify({id:command.id,result}));
      await poll();
    } catch (error) {
      if (command?.id && connection.readyState === WebSocket.OPEN) connection.send(JSON.stringify({id:command.id,result:{ok:false,error:String(error),uncertain:command.kind === 'insert'}}));
    } finally { if (counted) activeCommands--; }
  };
}
chrome.runtime.onMessage.addListener((message: any, sender: any, respond: any) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (message.kind === 'select') {
    (async () => {
      await initialization;
      await serializeTabChange(async () => {
        if (activeCommands > 0) throw Error('Дождитесь завершения текущей проверки или передачи заказа.');
        const key = message.key?.trim() || apiKey;
        if (!/^[A-Fa-f0-9]{64}$/.test(key)) throw Error('Скопируйте ключ из панели приложения.');
        const tab = await chrome.tabs.get(message.tabId);
        if (!tab.url?.startsWith('https://music.youtube.com/')) throw Error('Выбранная вкладка YouTube Music закрыта. Обновите список.');
        if (key !== apiKey) { generation++; socket?.close(); socket = null; }
        apiKey = key;
        await chrome.storage.local.set({apiKey});
        await chooseTab(message.tabId);
      });
      await connect(); respond({ok:true});
    })().catch(error => respond({ok:false,error:String(error)}));
    return true;
  }
  if (message.kind === 'status') {
    (async () => {
      await initialization; await refreshTabs();
      const tabs = (await musicTabs()).map((tab: any) => ({id:tab.id,title:tab.title || 'YouTube Music',url:tab.url,windowId:tab.windowId,index:tab.index,selected:tab.id === activeTab}));
      respond({connected:socket?.readyState === WebSocket.OPEN,activeTab,tabs});
    })().catch(error => respond({error:String(error)}));
    return true;
  }
  if (message.kind === 'focus') {
    (async () => {
      await initialization;
      if (activeTab === null) throw Error('Нет подключённой вкладки.');
      const tab = await chrome.tabs.get(activeTab);
      await chrome.tabs.update(tab.id,{active:true});
      await chrome.windows.update(tab.windowId,{focused:true});
      respond({ok:true});
    })().catch(error => respond({ok:false,error:String(error)}));
    return true;
  }
});
const scheduleRefresh = () => { void maintainConnection().catch(reportStartupError); };
chrome.tabs.onCreated.addListener(scheduleRefresh);
chrome.tabs.onUpdated.addListener(scheduleRefresh);
chrome.tabs.onRemoved.addListener(scheduleRefresh);
chrome.alarms.create('reconnect',{periodInMinutes:0.5});
chrome.alarms.onAlarm.addListener(scheduleRefresh);
// Chrome rejects top-level await in service workers, including imported modules.
// Register listeners synchronously; restore storage through an ordinary async function.
async function initialize() {
  const saved = await chrome.storage.local.get('apiKey');
  const session = await chrome.storage.session.get('activeTab');
  apiKey = saved.apiKey ?? ''; activeTab = session.activeTab ?? null;
}
function reportStartupError(error: unknown) {
  console.error('Stream Music: не удалось запустить соединение', error);
  void chrome.action.setBadgeText({text:'!'});
}
const initialization = initialize();
void initialization.then(async () => {
  await maintainConnection();
  setInterval(scheduleRefresh,2000);
}).catch(reportStartupError);
