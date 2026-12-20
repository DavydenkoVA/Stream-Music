import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('..',import.meta.url));
const sample=JSON.parse(await readFile(join(root,'tools','mixitup-template.json'),'utf8'));
const output=join(root,'imports','mixitup');await mkdir(output,{recursive:true});
const clone=value=>structuredClone(value);
const noResponse='__STREAM_MUSIC_NO_RESPONSE__';
function guid(name){const h=createHash('sha256').update('StreamMusic/MixItUp/'+name).digest('hex').slice(0,32);return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;}
const find=type=>sample.Actions.find(action=>action.$type.startsWith(`MixItUp.Base.Model.Actions.${type},`));
for(const name of ['song','skip','request']){
 const command=clone(sample);command.ID=guid(name);command.Name=`Stream Music — ${name}`;command.GroupName='Stream Music';command.Triggers=[name];
 command.IncludeExclamation=true;command.Wildcards=false;command.IsEnabled=true;command.Unlocked=false;command.IsEmbedded=false;
 const reset=clone(find('SpecialIdentifierActionModel'));
 Object.assign(reset,{ID:guid(name+'/reset'),Name:'Пометить отсутствие ответа',SpecialIdentifierName:'webrequestresult',ReplacementText:noResponse,MakeGloballyUsable:false,ShouldProcessMath:false,ReplaceSpecialIdentifiersInFunctions:false});
 const request=clone(find('WebRequestActionModel'));
 Object.assign(request,{ID:guid(name+'/http'),Name:'Stream Music: '+name,Url:`http://127.0.0.1:17845/api/${name}`+(name==='request'?'?user=$userdisplayname':name==='skip'?'?user=$username':''),ResponseType:0,HttpMethod:name==='song'?0:1,RequestBody:name==='request'?'$allargs':''});
 request.CustomHeaders={$type:request.CustomHeaders.$type};
 // Installed Mix It Up 1.6.x cannot override Content-Type. The local API accepts
 // a raw URL even when the bot labels it application/json; no custom header needed.
 request.JSONToSpecialIdentifiers={$type:request.JSONToSpecialIdentifiers.$type};
 const conditional=clone(find('ConditionalActionModel'));
 Object.assign(conditional,{ID:guid(name+'/nonempty'),Name:'Ответить, если ответ непустой',CaseSensitive:false,Operator:0,RepeatWhileTrue:false,CommandID:'00000000-0000-0000-0000-000000000000'});
 conditional.Clauses=[{...clone(conditional.Clauses[0]),ComparisionType:1,Value1:'$webrequestresult',Value2:noResponse,Value3:''}];
 const chat=clone(conditional.Actions[0]);Object.assign(chat,{ID:guid(name+'/chat'),Name:'Ответ в чат',ChatText:'$webrequestresult',SendAsStreamer:false,IsWhisper:false,WhisperUserName:null});
 conditional.Actions=[chat];command.Actions=[reset,request,conditional];
 await writeFile(join(output,name+'.miucommand'),JSON.stringify(command,null,2)+'\n','utf8');
 console.log(`Generated ${name}.miucommand`);
}
