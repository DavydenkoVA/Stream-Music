import {stripTypeScriptTypes} from 'node:module';
import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const root=fileURLToPath(new URL('..',import.meta.url));
const output=join(root,'extension','dist');
await mkdir(output,{recursive:true});
for(const file of ['background','page','popup','artwork']){
 const input=await readFile(join(root,'extension','src',file+'.ts'),'utf8');
 await writeFile(join(output,file+'.js'),stripTypeScriptTypes(input,{mode:'strip'}));
}
for(const file of ['manifest.json','popup.html','popup.css'])await copyFile(join(root,'extension',file),join(output,file));
console.log('Extension: '+output);
