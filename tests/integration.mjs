import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import http from 'node:http';
const root=fileURLToPath(new URL('..',import.meta.url));
const data=join(root,'.runtime','integration-'+Date.now());await mkdir(data,{recursive:true});
const port=17849,base=`http://127.0.0.1:${port}`;
const process=spawn(globalThis.process.env.STREAMMUSIC_TEST_APP||join(root,'artifacts','app','StreamMusic.exe'),[],{cwd:root,windowsHide:true,env:{...globalThis.process.env,STREAMMUSIC_DATA:data,STREAMMUSIC_PORT:String(port),DOTNET_ROOT:join(root,'nonexistent-runtime'),DOTNET_ROOT_X64:join(root,'nonexistent-runtime'),DOTNET_MULTILEVEL_LOOKUP:'0'}});
let ws;let state={videoId:'xxxxxxxxxxx',title:'Основной трек',artist:'Исполнитель',playing:false,paused:true,playlistLoaded:true,queueReadable:true,upcoming:['yyyyyyyyyyy'],sessionId:'integration',completionProtocol:1};
let heartbeat;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
try{
 for(let i=0;i<60;i++){try{if((await fetch(base+'/health')).ok)break;}catch{}if(i===59)throw Error('Server did not start');await delay(150);}
 const setup=await (await fetch(base+'/api/setup')).json();const key=setup.apiKey;
 assert.equal((await fetch(base+'/')).status,200);
 assert.equal((await fetch(base+'/panel.js')).status,200);
 assert.equal((await fetch(base+'/overlay.html')).status,200);
 const noPlayer=await fetch(base+'/api/request',{method:'POST',body:'https://youtu.be/aaaaaaaaaaa'});
 assert.equal(noPlayer.status,200);assert.equal(await noPlayer.text(),'Заказы музыки сейчас недоступны. Попробуйте позже.');
 assert.equal((await fetch(base+'/api/queue',{method:'DELETE'})).status,401);
 assert.equal((await fetch(base+'/api/player/skip',{method:'POST'})).status,401);
 assert.equal((await fetch(base+'/api/skip',{method:'POST',headers:{Origin:'https://evil.test'}})).status,403);
 assert.equal((await fetch(base+'/api/setup',{headers:{Origin:'https://evil.test'}})).status,403);
 const hostStatus=await new Promise((resolve,reject)=>{const request=http.get(base+'/health',{headers:{Host:'evil.test'}},response=>{response.resume();resolve(response.statusCode);});request.on('error',reject);});
 assert.equal(hostStatus,403);
 const api=async(path,method='GET',body)=>{const bot=path.startsWith('/api/request')||path.startsWith('/api/skip')||path==='/api/song';const response=await fetch(base+path,{method,headers:{...(bot?{}:{'X-Api-Key':key}),'Content-Type':'text/plain'},body});assert.equal(response.status,200);return response;};
 ws=new WebSocket(`ws://127.0.0.1:${port}/bridge?key=${key}`);
 await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
 const snapshot=()=>{if(ws.readyState===1)ws.send(JSON.stringify({kind:'snapshot',payload:state}));};
 const inserts=[];
 ws.onmessage=event=>{
  const cmd=JSON.parse(event.data);let result={ok:true};
  if(cmd.kind==='validate')result.track={videoId:cmd.payload.videoId,title:'Заказ '+cmd.payload.videoId,artist:'Автор',durationSeconds:120};
  if(cmd.kind==='insert'){inserts.push(cmd.payload.videoId);state.upcoming.unshift(cmd.payload.videoId);}
  if(cmd.kind==='skip' && state.playing){state.videoId=state.upcoming.shift();state.playlistLoaded=state.videoId==='yyyyyyyyyyy';result.skipped=cmd.payload.requestId?{requestId:cmd.payload.requestId,sessionId:state.sessionId}:null;}
  if(cmd.kind==='remove'){if(state.videoId===cmd.payload.videoId)state.videoId=state.upcoming.shift();state.upcoming=state.upcoming.filter(id=>id!==cmd.payload.videoId);}
  ws.send(JSON.stringify({id:cmd.id,result}));snapshot();
 };
 snapshot();heartbeat=setInterval(snapshot,300);await delay(100);
 // Mix It Up 1.6.30 sends its raw RequestBody as application/json even when a custom Content-Type is supplied.
 const mixItUpRequest=await fetch(base+'/api/request?user='+encodeURIComponent('Зритель & Co'),{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:'https://youtu.be/aaaaaaaaaaa?list=PL_example'});
 assert.equal(mixItUpRequest.status,200);assert.match(await mixItUpRequest.text(),/Добавлено/);
 const duplicate=await fetch(base+'/api/request?user=viewer',{method:'POST',headers:{'Content-Type':'application/json'},body:'https://youtu.be/aaaaaaaaaaa'});
 assert.equal(duplicate.status,200);assert.match(await duplicate.text(),/уже заказан/);
 const jsonOrder=await fetch(base+'/api/request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:'https://youtu.be/bbbbbbbbbbb',user:'second_viewer'})});
 assert.equal(jsonOrder.status,200);assert.match(await jsonOrder.text(),/Добавлено/);
 const queued=await(await api('/api/state')).json();assert.equal(queued.waiting[0].requestedBy,'Зритель & Co');assert.equal(queued.waiting[1].requestedBy,'second_viewer');
 assert.equal((await fetch(base+'/api/request',{method:'POST',headers:{'Content-Type':'application/json'},body:'{invalid'})).status,400);
 await delay(650);assert.equal(inserts.length,0);
 assert.equal(await(await api('/api/song')).text(),'Сейчас ничего не играет');
 assert.equal(await(await api('/api/player/skip','POST','')).text(),'');
 state.playing=true;state.paused=false;snapshot();await delay(1000);
 assert.deepEqual(inserts,['aaaaaaaaaaa']);
 assert.equal((await(await api('/api/state')).json()).waiting.length,2);
 assert.equal((await(await api('/api/state')).json()).connected,true,'bridge must remain connected after insertion');
 assert.match(await(await api('/api/skip','POST','')).text(),/Обновите шаблон/);
 assert.match(await(await api('/api/skip?user=Alice','POST','')).text(),/1\/3/);
 assert.match(await(await api('/api/skip?user=ALICE','POST','')).text(),/уже голосовали/);
 assert.match(await(await api('/api/skip?user=Bob','POST','')).text(),/2\/3/);
 assert.equal(state.videoId,'xxxxxxxxxxx');
 assert.match(await(await api('/api/skip?user=Carol','POST','')).text(),/Трек пропущен/);await delay(1000);
 assert.equal(state.videoId,'aaaaaaaaaaa');assert.equal(state.playlistLoaded,false);
 assert.deepEqual(inserts,['aaaaaaaaaaa','bbbbbbbbbbb']);
 assert.match(await(await api('/api/request','POST','https://youtu.be/ccccccccccc')).text(),/Добавлено/);
 await api('/api/player/skip','POST','');await delay(1000);assert.equal(state.videoId,'bbbbbbbbbbb');
 assert.deepEqual(inserts,['aaaaaaaaaaa','bbbbbbbbbbb','ccccccccccc']);
 await api('/api/player/skip','POST','');await delay(100);assert.equal(state.videoId,'ccccccccccc');
 await api('/api/player/skip','POST','');await delay(100);assert.equal(state.videoId,'yyyyyyyyyyy');
 assert.equal((await(await api('/api/state')).json()).active,null);
 assert.equal((await(await api('/api/state')).json()).waiting.length,0);
 assert.equal((await(await api('/api/now')).json()).visible,true);
 assert.match(await(await api('/api/request','POST','https://youtu.be/ddddddddddd')).text(),/Добавлено/);await delay(750);
 const pending=await(await api('/api/state')).json();assert.ok(pending.transfer?.confirmed);
 await api('/api/queue/'+pending.waiting[0].id,'DELETE');await delay(750);
 const removed=await(await api('/api/state')).json();assert.equal(removed.waiting.length,0);assert.equal(removed.removals.length,0);assert.ok(!state.upcoming.includes('ddddddddddd'));
 ws.close();await delay(100);assert.equal((await(await api('/api/now')).json()).visible,false);
 console.log('PASS HTTP + WebSocket + packaged private runtime: keyless bot, optional query/JSON user, admin auth, panel, overlay, pause, FIFO, voting, native removal, disconnect');
}finally{clearInterval(heartbeat);ws?.close();process.kill();await new Promise(resolve=>process.once('exit',resolve));await rm(data,{recursive:true,force:true});}
