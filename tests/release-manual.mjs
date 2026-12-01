// Requires an isolated Chrome/CDP on port 19222; no user browser/profile is accessed.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const pages=await(await fetch('http://127.0.0.1:19222/json/list')).json();
const ws=new WebSocket(pages.find(x=>x.type==='page').webSocketDebuggerUrl);
await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
let id=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}};
const call=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,m=>m.error?reject(Error(JSON.stringify(m.error))):resolve(m.result));ws.send(JSON.stringify({id:n,method,params}));});
const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});assert.ok(!r.exceptionDetails,JSON.stringify(r.exceptionDetails));return r.result.value;};
try{
 await call('Network.enable');await call('Network.setBlockedURLs',{urls:['http://*','https://*']});
 await call('Page.navigate',{url:new URL('../docs/release/Инструкция.html',import.meta.url).href});
 await new Promise(r=>setTimeout(r,500));
 assert.equal(await evaluate('document.title'),'Stream Music — инструкция 0.1.0');
 assert.equal(await evaluate('Array.from(document.querySelectorAll("nav a")).every(a=>document.querySelector(a.getAttribute("href")))'),true);
 assert.equal(await evaluate('document.querySelectorAll("script[src],link[rel=stylesheet],img[src]").length'),0);
 for(const width of [1360,390]){
   await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<500});
   await new Promise(r=>setTimeout(r,100));
   assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'),true,'page must fit at '+width);
   const shot=await call('Page.captureScreenshot',{format:'png'});
   await writeFile(new URL(`../artifacts/manual-${width}.png`,import.meta.url),Buffer.from(shot.data,'base64'));
 }
 await call('Emulation.setDeviceMetricsOverride',{width:1360,height:1000,deviceScaleFactor:1,mobile:false});
 await evaluate('document.getElementById("bot").scrollIntoView({behavior:"instant"})');
 await new Promise(r=>setTimeout(r,100));
 const bot=await call('Page.captureScreenshot',{format:'png'});await writeFile(new URL('../artifacts/manual-bot.png',import.meta.url),Buffer.from(bot.data,'base64'));
 assert.equal(await evaluate('document.querySelectorAll(".bot-action").length'),3);
 await call('Emulation.setEmulatedMedia',{media:'print'});
 const print=await call('Page.printToPDF',{printBackground:true,preferCSSPageSize:true});
 assert.ok(print.data.length>1000);
 console.log('PASS manual: offline assets, navigation targets, desktop/mobile width, bot illustration and PDF printing');
}finally{ws.close();}
