import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

test('MV3 worker has a synchronous module graph and registers listeners before storage resolves',async()=>{
  const listeners=[];
  const pending=[];
  const intervals=[];
  const context=vm.createContext({
    console,
    setInterval:callback=>{intervals.push(callback);return 1;},
    WebSocket:class {static OPEN=1;static CONNECTING=0;},
    chrome:{
      runtime:{id:'test-extension',onMessage:{addListener:callback=>listeners.push(callback)}},
      tabs:{query:async()=>[],onCreated:{addListener:callback=>listeners.push(callback)},onUpdated:{addListener:callback=>listeners.push(callback)},onRemoved:{addListener:callback=>listeners.push(callback)}},
      alarms:{create:()=>Promise.resolve(),onAlarm:{addListener:callback=>listeners.push(callback)}},
      action:{setBadgeText:()=>Promise.resolve(),setTitle:()=>Promise.resolve()},
      storage:{local:{get:()=>new Promise(resolve=>pending.push(resolve))},session:{get:()=>new Promise(resolve=>pending.push(resolve))}}
    }
  });
  const modules=new Map();
  async function load(url){
    if(modules.has(url.href))return modules.get(url.href);
    const module=new vm.SourceTextModule(await readFile(url,'utf8'),{context,identifier:url.href});
    modules.set(url.href,module);
    return module;
  }
  const worker=await load(new URL('../extension/dist/background.js',import.meta.url));
  await worker.link((specifier,parent)=>load(new URL(specifier,parent.identifier)));
  // This is the same V8 graph restriction enforced by Chromium service-worker registration.
  assert.equal(worker.hasAsyncGraph(),false,'Top-level await is disallowed in service workers');
  await worker.evaluate();
  assert.equal(listeners.length,5,'listeners must exist before asynchronous initialization completes');
  assert.ok(pending.length>0);
  pending.shift()({});await new Promise(resolve=>setImmediate(resolve));
  if(pending.length){pending.shift()({});await new Promise(resolve=>setImmediate(resolve));}
  assert.equal(intervals.length,1);
});

async function harness(initialTabs=[],selected=null){
 const events={},intervals=[],session=selected===null?{}:{activeTab:selected};
 const state={tabs:initialTabs,focused:null,window:null};
 const listen=name=>({addListener:callback=>{events[name]=callback;}});
 const sockets=[];
 class Socket{static OPEN=1;static CONNECTING=0;readyState=1;constructor(){sockets.push(this);}close(){this.readyState=3;this.onclose?.();}send(){}}
 const chrome={runtime:{id:'test-extension',onMessage:listen('message')},
   tabs:{query:async()=>state.tabs.filter(t=>t.url.startsWith('https://music.youtube.com/')),get:async id=>{const tab=state.tabs.find(t=>t.id===id);if(!tab)throw Error('Tab closed');return tab;},update:async id=>{state.focused=id;},onCreated:listen('created'),onUpdated:listen('updated'),onRemoved:listen('removed')},
   windows:{update:async id=>{state.window=id;}},
   alarms:{create:async()=>{},onAlarm:listen('alarm')},action:{setBadgeText:async()=>{},setTitle:async()=>{}},
   storage:{local:{get:async()=>({apiKey:'A'.repeat(64)}),set:async()=>{}},session:{get:async()=>({...session}),set:async value=>Object.assign(session,value),remove:async key=>{delete session[key];}}},
   scripting:{executeScript:async()=>[{result:{sessionId:'page'}}]}};
 const context=vm.createContext({console,WebSocket:Socket,chrome,setInterval:fn=>{intervals.push(fn);return 1;}});
 const cache=new Map();
 async function load(url){if(cache.has(url.href))return cache.get(url.href);const m=new vm.SourceTextModule(await readFile(url,'utf8'),{context,identifier:url.href});cache.set(url.href,m);return m;}
 const worker=await load(new URL('../extension/dist/background.js',import.meta.url));await worker.link((specifier,parent)=>load(new URL(specifier,parent.identifier)));assert.equal(worker.hasAsyncGraph(),false);await worker.evaluate();
 const flush=async()=>{for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));};
 await flush();
 const message=payload=>new Promise(resolve=>events.message(payload,{id:'test-extension'},resolve));
 return {state,session,events,sockets,chrome,flush,message};
}
const tab=(id,index=0,windowId=1)=>({id,index,windowId,title:`Playlist ${id}`,url:`https://music.youtube.com/playlist?list=PL${id}`});
test('automatically selects first matching tab and reports identity across windows',async()=>{
 const h=await harness([tab(33,0,2),tab(22,1),tab(11,0)]);
 assert.equal(h.session.activeTab,11);
 const status=await h.message({kind:'status'});assert.equal(status.activeTab,11);assert.equal(status.tabs.length,3);assert.equal(status.tabs[0].title,'Playlist 11');assert.equal(status.tabs[0].selected,true);
});
test('restores selected tab and does not steal selection when another tab opens',async()=>{
 const h=await harness([tab(11),tab(22,1)],22);assert.equal(h.session.activeTab,22);
 h.state.tabs.push(tab(33,2));h.events.created(tab(33,2));await h.flush();assert.equal(h.session.activeTab,22);
});
test('captures a new music tab when starting without one; replaces a closed selection',async()=>{
 const h=await harness();assert.equal(h.session.activeTab,undefined);
 h.state.tabs.push(tab(11));h.events.created(tab(11));await h.flush();assert.equal(h.session.activeTab,11);
 h.state.tabs.push(tab(22,1));h.state.tabs=h.state.tabs.filter(t=>t.id!==11);h.events.removed(11);await h.flush();assert.equal(h.session.activeTab,22);
 h.state.tabs=[];h.events.removed(22);await h.flush();assert.equal(h.session.activeTab,undefined);
});
test('manual switching and focus work from any browser tab',async()=>{
 const h=await harness([tab(11),tab(22,0,2)]);
 const selected=await h.message({kind:'select',tabId:22});assert.equal(selected.ok,true);assert.equal(h.session.activeTab,22);
 const focus=await h.message({kind:'focus'});assert.equal(focus.ok,true);assert.equal(h.state.focused,22);assert.equal(h.state.window,2);
 h.state.tabs.find(t=>t.id===22).url='https://example.com/';h.events.updated(22);await h.flush();assert.equal(h.session.activeTab,11);
});
test('does not switch tabs during a pending player command',async()=>{
 const h=await harness([tab(11),tab(22,1)]);let finish;
 h.chrome.scripting.executeScript=()=>new Promise(resolve=>{finish=resolve;});
 const command=h.sockets[0].onmessage({data:JSON.stringify({id:'validation',kind:'validate',payload:{videoId:'aaaaaaaaaaa'}})});
 await h.flush();const response=await h.message({kind:'select',tabId:22});assert.equal(response.ok,false);assert.equal(h.session.activeTab,11);
 h.chrome.scripting.executeScript=async()=>[{result:{sessionId:'page'}}];finish([{result:{ok:false,error:'test'}}]);await command;
});
