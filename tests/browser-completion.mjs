// Isolated Chrome/CDP; real HTMLMediaElement ending, with a model of YTM's DOM interfaces.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const targets=await(await fetch('http://127.0.0.1:19222/json/list')).json();
const ws=new WebSocket(targets.find(x=>x.type==='page').webSocketDebuggerUrl);
await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}};
const call=(method,params={})=>new Promise((resolve,reject)=>{const key=++id;pending.set(key,m=>m.error?reject(Error(JSON.stringify(m.error))):resolve(m.result));ws.send(JSON.stringify({id:key,method,params}));});
try{
 const source=(await readFile(new URL('../extension/dist/page.js',import.meta.url),'utf8')).replace('export async function','async function');
 const wav=Buffer.alloc(44+16000);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(16000,40);
 const expression=`(async()=>{
 ${source}
 window.__streamMusicSession='isolated-media-test';window.__streamMusicEnded=[];
 document.body.innerHTML='<ytmusic-app></ytmusic-app><div id="movie_player"><video muted></video></div>';
 const p=document.getElementById('movie_player'),v=document.querySelector('video');
 p.getVideoData=()=>({video_id:'aaaaaaaaaaa',title:'Test'});p.getPlayerState=()=>v.ended?0:v.paused?2:1;
 document.querySelector('ytmusic-app').networkManager={fetch:async()=>({})};
 v.muted=true;v.src='data:audio/wav;base64,${wav.toString('base64')}';await v.play();
 const armed=await pageCommand('watch',{requestId:'real-ended',videoId:'aaaaaaaaaaa'});
 const before=(await pageCommand('snapshot')).ended;
 await Promise.race([new Promise(r=>v.addEventListener('ended',r,{once:true})),new Promise((_,r)=>setTimeout(()=>r(Error('No ended event')),5000))]);
 return {armed,before,after:(await pageCommand('snapshot')).ended,ended:v.ended};
 })()`;
 const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
 assert.ok(!result.exceptionDetails,JSON.stringify(result.exceptionDetails));const value=result.result.value;
 assert.equal(value.armed.ok,true);assert.deepEqual(value.before,[]);assert.equal(value.ended,true);assert.equal(value.after[0].requestId,'real-ended');
 console.log('PASS: real Chrome media ended event records the armed request; no premature completion');
}finally{ws.close();}
