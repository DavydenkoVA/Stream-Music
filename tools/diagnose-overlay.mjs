// Attach only to a separately launched test Chrome, never to the user's normal profile.
const port=process.env.CHROME_DEBUG_PORT || '19222';
const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page=pages.find(p=>p.type==='page');
if(!page)throw Error('No test page');
const ws=new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
let nextId=0;const pending=new Map();
ws.onmessage=event=>{
 const message=JSON.parse(event.data);
 if(message.id){pending.get(message.id)?.(message);pending.delete(message.id);}
 else if(message.method==='Network.loadingFailed')console.log('LOAD FAILED',message.params.type,message.params.errorText,message.params.blockedReason??'');
 else if(message.method==='Log.entryAdded')console.log('BROWSER',message.params.entry.level,message.params.entry.text);
};
const call=(method,params={})=>new Promise(resolve=>{const id=++nextId;pending.set(id,resolve);ws.send(JSON.stringify({id,method,params}));});
await call('Network.enable');await call('Log.enable');
if(process.argv.includes('--block-external'))await call('Network.setBlockedURLs',{urls:['*://*.ytimg.com/*','*://*.googleusercontent.com/*','*://*.ggpht.com/*']});
await call('Page.navigate',{url:'http://127.0.0.1:17845/overlay.html'});
await new Promise(resolve=>setTimeout(resolve,6000));
const result=await call('Runtime.evaluate',{expression:`JSON.stringify({visible:!document.getElementById('card')?.hidden,src:document.getElementById('cover')?.getAttribute('src'),complete:document.getElementById('cover')?.complete,width:document.getElementById('cover')?.naturalWidth})`,returnByValue:true});
console.log(result.result?.result?.value ?? result);
ws.close();
