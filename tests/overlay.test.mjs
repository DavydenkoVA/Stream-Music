import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {isArtworkUrl} from '../extension/dist/artwork.js';

test('cover downloads allow only HTTPS image hosts',()=>{
 assert.equal(isArtworkUrl('https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg'),true);
 assert.equal(isArtworkUrl('https://lh3.googleusercontent.com/example'),true);
 for(const url of ['http://i.ytimg.com/a','https://i.ytimg.com.evil.test/a','https://evil.test/a','https://user:pass@i.ytimg.com/a','https://i.ytimg.com:8443/a'])assert.equal(isArtworkUrl(url),false);
});
test('OBS cover uses local image once, never the external thumbnail',async()=>{
 const elements=Object.fromEntries(['card','cover','title','artist'].map(id=>[id,{hidden:false,textContent:''}]));
 let assigned=0,src=null,interval;
 Object.assign(elements.cover,{getAttribute:()=>src,setAttribute:(_,value)=>{assigned++;src=value;},removeAttribute:()=>{src=null;}});
 const state={visible:true,player:{title:'Track',artist:'Artist',thumbnail:'https://i.ytimg.com/blocked.jpg'},artworkUrl:'/api/artwork/aaaaaaaaaaa'};
 const context=vm.createContext({document:{getElementById:id=>elements[id]},fetch:async()=>({ok:true,json:async()=>state}),setInterval:callback=>{interval=callback;},Date});
 vm.runInContext(await readFile(new URL('../src/StreamMusic/wwwroot/overlay.js',import.meta.url),'utf8'),context);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(src,'/api/artwork/aaaaaaaaaaa');assert.equal(assigned,1);
 await interval();await interval();assert.equal(assigned,1,'polling must not restart an in-flight image load');
 state.player.videoId='bbbbbbbbbbb';state.artworkUrl=null;await interval();assert.equal(src,null);
 state.visible=false;await interval();assert.equal(elements.card.hidden,true);
});
