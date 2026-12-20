import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pageCommand} from '../extension/dist/page.js';

function fixture({paused=false,live=false,available=true}={}) {
  const ids={x:'xxxxxxxxxxx',a:'aaaaaaaaaaa',y:'yyyyyyyyyyy'};
  let current=ids.x, playerState=paused?2:1;
  const entry=(id,selected=false)=>({playlistPanelVideoRenderer:{videoId:id,selected,title:{simpleText:id}}});
  const state={queue:{items:[entry(ids.x,true),entry(ids.y)],nextQueueItemId:3,shuffleEnabled:true,playlistId:'PL-test'}};
  const calls=[];
  const player={getVideoData:()=>({video_id:current,title:'Title',author:'Artist'}),getPlayerState:()=>playerState,getPlaylistId:()=> 'PL-test',getAdState:()=>-1};
  const queue={queue:{store:{store:{getState:()=>state}}},dispatch:command=>{calls.push(command);if(command.type==='REMOVE_ITEM')state.queue.items.splice(command.payload,1);else state.queue.items.splice(command.payload.index,0,...command.payload.items);}};
  const app={networkManager:{fetch:async(endpoint,body)=> endpoint==='/player'?{playabilityStatus:{status:available?'OK':'ERROR'},videoDetails:{videoId:body.videoId,title:'Заказ',author:'Автор',lengthSeconds:'123',isLiveContent:live}}:{queueDatas:[{content:entry(body.videoIds[0])}]}}};
  let clicks=0;
  const media=new EventTarget();media.ended=false;
  globalThis.window={};
  globalThis.document={querySelector:selector=> selector==='ytmusic-app'?app:selector==='#movie_player'?player:selector.includes('video')?media:selector.includes('#queue')?queue:selector.includes('next-button')?{disabled:false,getAttribute:()=>null,click:()=>{clicks++;current=ids.y;}}:null};
  return {ids,state,calls,app,queue,media,get clicks(){return clicks;},setPaused(){playerState=2;},setCurrent(id){current=id;}};
}
test('snapshot reads native queue without confusing ad state -1 with an ad',async()=>{
  const f=fixture();const snapshot=await pageCommand('snapshot');assert.equal(snapshot.playing,true);assert.equal(snapshot.playlistLoaded,true);assert.deepEqual(snapshot.upcoming,[f.ids.y]);
});
test('validation reads metadata without inserting or changing playback',async()=>{
 const f=fixture({paused:true});const result=await pageCommand('validate',{videoId:f.ids.a});
 assert.equal(result.ok,true);assert.equal(result.track.durationSeconds,123);assert.equal(f.calls.length,0);assert.equal((await pageCommand('snapshot')).paused,true);
});
test('unavailable and live tracks are rejected before acceptance',async()=>{
 let f=fixture({live:true});assert.equal((await pageCommand('validate',{videoId:f.ids.a})).ok,false);
 f=fixture({available:false});assert.equal((await pageCommand('validate',{videoId:f.ids.a})).ok,false);
});
test('insert keeps the native successor and shuffle flag; same operation is idempotent',async()=>{
 const f=fixture();const payload={videoId:f.ids.a,baselineVideoId:f.ids.x};
 assert.equal((await pageCommand('insert',payload,'operation-1')).ok,true);
 assert.deepEqual(f.state.queue.items.map(x=>x.playlistPanelVideoRenderer.videoId),[f.ids.x,f.ids.a,f.ids.y]);
 assert.equal(f.calls[0].payload.shuffleEnabled,true);
 assert.equal((await pageCommand('insert',payload,'operation-1')).ok,true);assert.equal(f.calls.length,1);
});
test('pause during fetching prevents late insertion',async()=>{
 const f=fixture();const fetch=f.app.networkManager.fetch;
 f.app.networkManager.fetch=async(...args)=>{const result=await fetch(...args);f.setPaused();return result;};
 assert.equal((await pageCommand('insert',{videoId:f.ids.a,baselineVideoId:f.ids.x},'operation-2')).ok,false);
 assert.equal(f.calls.length,0);
});
test('skip on pause does not click the native next button',async()=>{
 const f=fixture({paused:true});assert.equal((await pageCommand('skip')).ok,true);assert.equal(f.clicks,0);
});
test('post-dispatch failure remains uncertain and cannot be replayed',async()=>{
 const f=fixture();let calls=0;f.queue.dispatch=()=>{calls++;throw Error('Simulated failure after dispatch');};
 const args=['insert',{videoId:f.ids.a,baselineVideoId:f.ids.x},'operation-3'];
 assert.equal((await pageCommand(...args)).uncertain,true);assert.equal((await pageCommand(...args)).uncertain,true);assert.equal(calls,1);
});
test('ended fact belongs to the armed request, survives repeated snapshots, and ignores ordinary changes',async()=>{
 const f=fixture();await pageCommand('watch',{requestId:'order-a',videoId:f.ids.x});
 assert.deepEqual((await pageCommand('snapshot')).ended,[]);
 f.media.ended=true;f.media.dispatchEvent(new Event('ended'));
 const facts=(await pageCommand('snapshot')).ended;assert.equal(facts.length,1);assert.equal(facts[0].requestId,'order-a');
 assert.deepEqual((await pageCommand('snapshot')).ended,facts);
});
test('media reset and unrelated track ending cannot finish the armed request',async()=>{
 const f=fixture();await pageCommand('watch',{requestId:'order-a',videoId:f.ids.x});
 f.setCurrent(f.ids.y);f.media.ended=true;f.media.dispatchEvent(new Event('ended'));
 assert.deepEqual((await pageCommand('snapshot')).ended,[]);
 f.setCurrent(f.ids.x);f.media.dispatchEvent(new Event('emptied'));f.media.dispatchEvent(new Event('ended'));
 assert.deepEqual((await pageCommand('snapshot')).ended,[]);
});
test('skip returns a request-specific fact only after the current video changes',async()=>{
 const f=fixture();const result=await pageCommand('skip',{requestId:'order-a',videoId:f.ids.x});
 assert.equal(result.ok,true);assert.equal(result.skipped.requestId,'order-a');assert.equal(f.clicks,1);
 const stale=await pageCommand('skip',{requestId:'order-a',videoId:f.ids.x});assert.equal(stale.ok,false);assert.equal(f.clicks,1);
});


test('queue metadata validates when separate player endpoint rejects all requests',async()=>{
 const f=fixture();let playerCalls=0;
 f.app.networkManager.fetch=async(endpoint,body)=>{
  if(endpoint==='/player'){playerCalls++;throw {message:'Player metadata rejected'};}
  return {queueDatas:[{content:{playlistPanelVideoRenderer:{videoId:body.videoIds[0],isPlayable:true,title:{runs:[{text:'Chicken Attack'}]},lengthText:{simpleText:'3:42'}}}}]};
 };
 const result=await pageCommand('validate',{videoId:f.ids.a});assert.equal(result.ok,true);assert.equal(result.track.durationSeconds,222);assert.equal(playerCalls,0);assert.equal(f.calls.length,0);
});
test('validation preserves stage and plain-object rejection details',async()=>{
 const f=fixture();f.app.networkManager.fetch=async()=>{throw {message:'Network unavailable'};};
 const result=await pageCommand('validate',{videoId:f.ids.a});assert.equal(result.ok,false);assert.match(result.error,/добавление в очередь.*Network unavailable/);
});
test('live YTM queue metadata without isPlayable does not trigger the failing player request',async()=>{
 const f=fixture();let playerCalls=0;
 f.app.networkManager.fetch=async(endpoint,body)=>{
  if(endpoint==='/player'){
   playerCalls++;
   return {playabilityStatus:{status:'UNPLAYABLE',reason:'Необходимо перезагрузить страницу.'},videoDetails:{videoId:body.videoId}};
  }
  const renderer={videoId:body.videoIds[0],title:{runs:[{text:'Chicken Attack (feat. Исии, Такэо)'}]},lengthText:{runs:[{text:'3:59'}],accessibility:{accessibilityData:{label:'3 минуты 59 секунд'}}}};
  return {queueDatas:[{content:{playlistPanelVideoRenderer:renderer}}]};
 };
 const result=await pageCommand('validate',{videoId:'miomuSGoPzI'});
 assert.equal(result.ok,true);assert.equal(result.track.durationSeconds,239);assert.equal(playerCalls,0);assert.equal(f.calls.length,0);
});
test('explicitly unavailable queue entry is rejected even with title and duration',async()=>{
 const f=fixture();
 f.app.networkManager.fetch=async(_,body)=>({queueDatas:[{content:{playlistPanelVideoRenderer:{videoId:body.videoIds[0],isPlayable:false,title:{simpleText:'Unavailable'},lengthText:{simpleText:'3:59'}}}}]});
 assert.equal((await pageCommand('validate',{videoId:f.ids.a})).ok,false);assert.equal(f.calls.length,0);
});
test('native removal affects only matching upcoming track and is safe to retry',async()=>{
 const f=fixture();const result=await pageCommand('remove',{videoId:f.ids.y});assert.equal(result.ok,true);
 assert.deepEqual(f.state.queue.items.map(x=>x.playlistPanelVideoRenderer.videoId),[f.ids.x]);assert.equal(f.clicks,0);
 assert.equal((await pageCommand('remove',{videoId:f.ids.y})).ok,true);assert.equal(f.calls.length,1);
});
test('native removal skips current track once and repeated delivery does not skip its successor',async()=>{
 const f=fixture();assert.equal((await pageCommand('remove',{videoId:f.ids.x})).ok,true);assert.equal(f.clicks,1);
 assert.equal((await pageCommand('remove',{videoId:f.ids.x})).ok,true);assert.equal(f.clicks,1);
});
