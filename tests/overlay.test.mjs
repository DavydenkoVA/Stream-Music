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
 const elements=Object.fromEntries(['card','cover','title','titleText','artist'].map(id=>[id,{hidden:false,textContent:''}]));
 let assigned=0,src=null,interval;
 elements.title.clientWidth=500;elements.titleText.scrollWidth=200;
 Object.assign(elements.cover,{getAttribute:()=>src,setAttribute:(_,value)=>{assigned++;src=value;},removeAttribute:()=>{src=null;}});
 const state={visible:true,player:{title:'Track',artist:'Artist',thumbnail:'https://i.ytimg.com/blocked.jpg'},artworkUrl:'/api/artwork/aaaaaaaaaaa'};
 const context=vm.createContext({document:{getElementById:id=>elements[id],fonts:{ready:Promise.resolve()}},ResizeObserver:class{observe(){}},fetch:async()=>({ok:true,json:async()=>state}),setInterval:callback=>{interval=callback;},Date});
 vm.runInContext(await readFile(new URL('../src/StreamMusic/wwwroot/overlay.js',import.meta.url),'utf8'),context);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(src,'/api/artwork/aaaaaaaaaaa');assert.equal(assigned,1);
 await interval();await interval();assert.equal(assigned,1,'polling must not restart an in-flight image load');
 state.player.videoId='bbbbbbbbbbb';state.artworkUrl=null;await interval();assert.equal(src,null);
 state.visible=false;await interval();assert.equal(elements.card.hidden,true);
});

test('long title scrolls both ways at 40 px/s with pauses and polling does not restart it',async()=>{
 const elements=Object.fromEntries(['card','cover','title','titleText','artist'].map(id=>[id,{hidden:false,textContent:''}]));
 let animations=[],cancelled=0,interval;
 elements.title.clientWidth=200;elements.titleText.scrollWidth=600;
 elements.titleText.animate=(frames,options)=>{animations.push({frames,options});return{cancel(){cancelled++;}};};
 Object.assign(elements.cover,{getAttribute:()=>null,removeAttribute(){}});
 const state={visible:true,player:{title:'Long title',artist:'Artist'}};
 const context=vm.createContext({document:{getElementById:id=>elements[id],fonts:{ready:Promise.resolve()}},ResizeObserver:class{observe(){}},fetch:async()=>({ok:true,json:async()=>state}),setInterval:fn=>{interval=fn;},Date});
 vm.runInContext(await readFile(new URL('../src/StreamMusic/wwwroot/overlay.js',import.meta.url),'utf8'),context);
 await new Promise(resolve=>setImmediate(resolve));
 const before=animations.length;await interval();await interval();assert.equal(animations.length,before);
 assert.equal(animations.at(-1).options.duration,23000);assert.equal(animations.at(-1).frames[1].offset,1000/23000);
 assert.equal(animations.at(-1).frames[2].transform,'translateX(-400px)');
 assert.equal(animations.at(-1).frames[2].offset,11000/23000);
 assert.equal(animations.at(-1).frames[3].offset,13000/23000);
 assert.equal(animations.at(-1).frames[3].transform,'translateX(-400px)');
 assert.equal(animations.at(-1).frames[4].transform,'translateX(0)');
 assert.equal(animations.at(-1).frames[4].offset,1);
 elements.titleText.scrollWidth=100;await interval();assert.ok(cancelled>0);assert.equal(animations.length,before);
});
