// Requires an isolated headless Chrome at CHROME_DEBUG_PORT (default 19222).
// Blocks external artwork hosts to reproduce OBS without direct image-server access.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,rm,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const root=fileURLToPath(new URL('..',import.meta.url));
const data=join(root,'.runtime','artwork-test-'+Date.now());await mkdir(data,{recursive:true});
const app=spawn(join(root,'artifacts/app/StreamMusic.exe'),[],{windowsHide:true,env:{...process.env,STREAMMUSIC_DATA:data,STREAMMUSIC_PORT:'17849'}});
let browser,bridge;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
try{
 const targets=await(await fetch(`http://127.0.0.1:${process.env.CHROME_DEBUG_PORT||19222}/json/list`)).json();
 browser=new WebSocket(targets.find(p=>p.type==='page').webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{browser.onopen=resolve;browser.onerror=reject;});
 let id=0;const pending=new Map();
 browser.onmessage=event=>{const m=JSON.parse(event.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}};
 const call=(method,params={})=>new Promise((resolve,reject)=>{const next=++id;pending.set(next,m=>m.error?reject(Error(JSON.stringify(m.error))):resolve(m.result));browser.send(JSON.stringify({id:next,method,params}));});
 const generated=await call('Runtime.evaluate',{expression:`(()=>{const canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;const ctx=canvas.getContext('2d');ctx.fillStyle='#45ad84';ctx.fillRect(0,0,32,32);return canvas.toDataURL('image/jpeg').split(',')[1];})()`,returnByValue:true});
 const jpeg=generated.result.value;
 for(let i=0;i<60;i++){try{if((await fetch('http://127.0.0.1:17849/health')).ok)break;}catch{}await wait(100);}
 const setup=await(await fetch('http://127.0.0.1:17849/api/setup')).json();
 bridge=new WebSocket(`ws://127.0.0.1:17849/bridge?key=${setup.apiKey}`);await new Promise((resolve,reject)=>{bridge.onopen=resolve;bridge.onerror=reject;});
 const snapshot={videoId:'aaaaaaaaaaa',sessionId:'cover-test',title:'Проверка обложки',artist:'Локальное изображение',playing:true,playlistLoaded:true,thumbnail:'https://i.ytimg.com/blocked.jpg'};
 bridge.send(JSON.stringify({kind:'snapshot',payload:snapshot}));
 bridge.send(JSON.stringify({kind:'artwork',payload:{videoId:snapshot.videoId,sessionId:snapshot.sessionId,base64:jpeg}}));
 await wait(150);
 const now=await(await fetch('http://127.0.0.1:17849/api/now')).json();assert.equal(now.artworkUrl,'/api/artwork/aaaaaaaaaaa');
 const image=await fetch('http://127.0.0.1:17849'+now.artworkUrl);assert.equal(image.headers.get('content-type'),'image/jpeg');assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'),jpeg);
 await call('Network.enable');await call('Network.setBlockedURLs',{urls:['*://*.ytimg.com/*','*://*.googleusercontent.com/*','*://*.ggpht.com/*']});
 await call('Emulation.setDeviceMetricsOverride',{width:700,height:130,deviceScaleFactor:1,mobile:false});
 await call('Page.navigate',{url:'http://127.0.0.1:17849/overlay.html'});await wait(1600);
 const rendered=await call('Runtime.evaluate',{expression:`JSON.stringify({width:document.getElementById('cover').naturalWidth,src:document.getElementById('cover').getAttribute('src'),visible:!document.getElementById('card').hidden})`,returnByValue:true});
 const result=JSON.parse(rendered.result.value);assert.equal(result.width,32);assert.equal(result.visible,true);assert.equal(result.src,'/api/artwork/aaaaaaaaaaa');
 const screenshot=await call('Page.captureScreenshot',{format:'png'});await writeFile(join(root,'artifacts/overlay-local-cover.png'),Buffer.from(screenshot.data,'base64'));
 console.log('PASS browser: visible local cover with all external artwork hosts blocked');
}finally{bridge?.close();browser?.close();app.kill();await new Promise(resolve=>app.once('exit',resolve));await rm(data,{recursive:true,force:true});}
