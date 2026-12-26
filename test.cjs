const assert=require('node:assert/strict')
const e=require('./engine.js')
assert.equal(e.stamp(3707),'01:01:47')
assert.equal(e.suggest('ובבוקר למדנו מאמרי חסידס.')[0].to,'מאמרי חסידות')
assert.equal(e.suggest('דוס הייסט, אמרו.')[0].to,'דאָס הייסט')
assert.equal(e.suggest('נו', [['נו','אָנוּ']])[0].to,'אָנוּ')
const a=e.parse('[00:00:04] ראשון\n[00:00:04] שני\n[00:01:06–00:01:15] ◇ אחרון')
assert.equal(a.length,3)
assert.deepEqual(e.align(a,a),a.map(r=>r.a))
assert.deepEqual(e.align([a[0],a[2]],a),['ראשון שני','◇ אחרון'])
assert.throws(()=>e.parse('טקסט ללא תזמון'))
assert.throws(()=>e.parse('[00:00:30] ה\n[00:00:05] א'))
assert.equal(e.sources('אמרו היום בשיעור דבר נפלא',[['המקור',' היום בשיעור דבר ']]).length,1)
console.log('10 checks passed')
const L=require('./lexicon.js')
const one={a:'לומדים חסידס בבוקר',b:'לומדים חסידות בבוקר',t:4}
assert.deepEqual(L.differences(one.a,one.b),[['חסידס','חסידות']])
assert.equal(L.differences(one.a,one.a).length,0)
assert.equal(L.extract([{a:'[חזרה חשודה לבדיקה] חסידס',t:2}]).length,0)
let examples=['א','א','ב',''].map((speaker,id)=>({id,speaker,hits:L.extract([one,one])}))
let winner=L.rank(examples)[0]
assert.equal(winner.speakers.size,2)
assert.equal(winner.files.size,4)
assert.equal(winner.n,8)
console.log('6 collection checks passed')
const terms=L.terms([{a:'ההתוועדות החסידית והתקשרות',b:'ההתוועדות החסידית והתקשרות',t:0}])
assert.ok(terms.length)
assert.equal(L.rank([{terms,id:1,speaker:''}],true).length,0)
assert.ok(L.rank([{terms,id:1,speaker:''},{terms,id:2,speaker:''}],true).length)
assert.equal(L.terms([{a:'והתקשרות',b:'התוועדות',t:0}]).length,0)
console.log('4 vocabulary checks passed')
const sample=(id,a,b=a,speaker='')=>({id,rows:[{a,b,t:4}],state:'done',speaker})
const bad='מיתוועדים',good='מתוועדים'
const x=sample('x','אנחנו '+bad,'אנחנו '+good,'אלף')
const y=sample('y','היום '+good,undefined,'בית')
const z=sample('z','מחר '+good,undefined,'בית')
const inferred=L.learn([x,y,z])
assert.equal(inferred.length,1)
const rule=inferred[0]
assert.equal(rule.from,bad)
assert.equal(rule.to,good)
assert.equal(rule.files.size,3)
assert.equal(rule.speakers.size,2)
assert.equal(L.learn([x,y,{...y,id:'copy'}]).length,0)
assert.equal(L.learn([x,y,{...z,state:'paused'}]).length,0)
assert.equal(L.learn([x,y,z,sample('w','גם '+bad)]).length,0)
assert.equal(L.learn([x,y,z],[{id:rule.id,from:bad,to:good,accept:false}]).length,0)
assert.equal(L.learn([x,y,z],[{id:rule.id,from:bad,to:good,accept:true}]).length,0)
assert.equal(L.learn([x,y,sample('w','[שמע חלש] '+good)]).length,0)
assert.equal(L.learn([sample('t',x.rows[0].b,x.rows[0].a),y,z])[0].to,good)
const lookup=new Map([[bad,rule]])
assert.equal(L.supplement('אז ״'+bad+'״.',[],lookup)[0].start,4)
assert.equal(L.supplement('כש'+bad,[],lookup).length,0)
assert.equal(L.supplement(bad,[{start:0,from:bad,to:'אחר'}],lookup).length,1)
console.log('15 independent evidence checks passed')
const D=require('./drive.js')
const folder=D.parseLink('https://drive.google.com/drive/u/1/folders/test-folder?resourcekey=test-resource')
const file=D.parseLink('https://drive.google.com/file/d/test-id/view?resourcekey=test-resource')
assert.equal(folder.folder,true)
assert.equal(file.folder,false)
assert.equal(D.parseLink('https://drive.google.com.evil.invalid/file/d/test-id/view'),null)
assert.equal(D.parseLink('https://drive.google.com/drive/my-drive'),null)
assert.equal(D.parseLink('https://drive.google.com/open?id=test-id').id,'test-id')
const g={ViewId:{DOCS:0},DocsView:class {
 setIncludeFolders(yes){this.folders=yes;return this}
 setSelectFolderEnabled(yes){this.selectFolders=yes;return this}
 setOwnedByMe(v){this.owner=v}
 setEnableDrives(v){this.drives=v}
 setParent(v){this.parent=v}
 setFileIds(v){this.file=v}
}}
assert.deepEqual({...D.view(g,'shared')},{folders:true,selectFolders:false,owner:false})
assert.deepEqual({...D.view(g,'drives')},{folders:true,selectFolders:false,drives:true})
assert.deepEqual({...D.view(g,'all')},{folders:true,selectFolders:false})
assert.equal(D.view(g,'link',folder).parent,folder.id)
assert.equal(D.view(g,'link',file).file,file.id)
const mixed=[{id:file.id,name:'sample.MP3',mimeType:'application/octet-stream'},{id:'x',name:'recording',mimeType:'audio/aac'},{id:'y',name:'notes.pdf',mimeType:'application/pdf'},{id:'z',name:'folder.mp3',mimeType:'application/vnd.google-apps.folder'}]
assert.deepEqual(D.selected(mixed,file),[{id:'test-id',name:'sample.MP3',resource:'test-resource'},{id:'x',name:'recording',resource:''}])
assert.equal(D.selected(mixed,folder)[0].resource,'')
assert.equal(D.selected([{...mixed[0],resourceKey:'picker-key'}],file)[0].resource,'picker-key')
console.log('13 Drive picker checks passed')

const Flow=require('./audio.js')
async function audioTests(){
 const samples=new Float32Array(61*16000).fill(.1)
 samples.fill(0,25*16000,26*16000)
 const cut=Flow.boundary(samples)
 assert.ok(cut>25*16000&&cut<26*16000)
 assert.equal(Flow.boundary(new Float32Array(28*16000)),28*16000)
 const chunks=[]
 for await(const block of Flow.divide([samples.slice(0,50000),samples.slice(50000)],()=>true))chunks.push(block)
 assert.equal(chunks[0].length,cut)
 assert.ok(chunks.every(c=>c.length<=28*16000))
 assert.deepEqual(Buffer.concat(chunks.map(c=>Buffer.from(c.buffer))),Buffer.from(samples.buffer))
 const again=[]
 for await(const b of Flow.divide([samples.subarray(cut)],()=>true))again.push(b.length)
 assert.deepEqual(again,chunks.slice(1).map(c=>c.length))
 let active=true,count=0
 for await(const b of Flow.divide([samples],()=>active,false)){
  assert.equal(b.length,28*16000);active=false;count++
 }
 assert.equal(count,1)
 const data=Uint8Array.from({length:35},(_,i)=>i)
 const reads=[],read=Flow.ranged(data.length,async(a,b)=>{reads.push([a,b]);return data.slice(a,b)},8)
 assert.deepEqual(await read(7,14),data.slice(7,14))
 assert.deepEqual(await read(8,12),data.slice(8,12))
 assert.deepEqual(reads,[[0,8],[8,16]])
 assert.deepEqual(await read(31,35),data.slice(31))
 await assert.rejects(read(-1,1))
 await assert.rejects(read(15,36))
 await assert.rejects(Flow.ranged(35,async()=>new Uint8Array(1))(0,8))
 console.log('Audio boundaries, sample continuity, resume, cancellation and ranged reads passed')
}
audioTests().catch(e=>{console.error(e);process.exitCode=1})

// Exercise cache recovery with a tiny stand-in. No network access or live model downloads.
async function cacheRecovery(){
 const vm=require('node:vm'),fs=require('node:fs')
 const {createHash,webcrypto}=require('node:crypto')
 const hash=data=>createHash('sha256').update(data).digest()
 const valid=Buffer.from([8,7,18,2,4,6]),damaged=Buffer.from([8,7,18,2,4,5])
 const key='https://huggingface.co/ivrit-ai/whisper-large-v3-turbo-onnx/resolve/main/onnx/test.onnx'
 const entries=new Map([[key,damaged],['keep',valid]])
 const cache={match:async k=>entries.has(k)?new Response(entries.get(k)):undefined,
  delete:async k=>entries.delete(k),put:async(k,r)=>entries.set(k,Buffer.from(await r.arrayBuffer()))}
 let calls=0,reply=valid
 const ctx=vm.createContext({self:{},crypto:webcrypto,Response,AbortSignal,postMessage:()=>{},
  caches:{open:async name=>{assert.equal(name,'transformers-cache');return cache}},
  fetch:async url=>{assert.equal(url,key+'?download=true');calls++;return new Response(reply)}})
 vm.runInContext(fs.readFileSync(require.resolve('./recognition.js'),'utf8'),ctx)
 assert.equal(vm.runInContext("Object.keys(whisperWeights).sort().join(',')",ctx),'base,ivrit,tiny,yit')
 ctx.expected=[valid.length,hash(hash(valid)).toString('hex')]
 vm.runInContext("whisperWeights.ivrit={'test.onnx':expected}",ctx)
 assert.equal(await ctx.repairWhisper('ivrit'),true)
 assert.deepEqual(entries.get(key),valid)
 assert.equal(await ctx.repairWhisper('ivrit'),false)
 assert.equal(calls,1)
 reply=damaged;entries.set(key,damaged)
 await assert.rejects(ctx.repairWhisper('ivrit'))
 assert.ok(!entries.has(key))
 assert.equal(entries.get('keep'),valid)
 const messages=[]
 ctx.postMessage=message=>messages.push(message)
 vm.runInContext("initialize=async()=>{throw Error('protobuf')};repairWhisper=async()=>true",ctx)
 const pcm=new Float32Array([.012,-.012])
 await ctx.self.onmessage({data:{model:'base',language:'yi',pcm}})
 assert.equal(messages.at(-1).retry,true)
 assert.equal(messages.at(-1).pcm,pcm)
 assert.ok(Math.abs(pcm[0]-.012)<.00001)
 await ctx.self.onmessage({data:{model:'base',language:'yi',pcm,retried:true}})
 assert.ok(messages.at(-1).error.includes('7'))
 assert.equal(messages.filter(m=>m.retry).length,1)
 console.log('Model cache recovery, same-length corruption, isolation and one worker retry passed')
}
cacheRecovery().catch(e=>{console.error(e);process.exitCode=1})
assert.equal(e.suggest('פרשס השבוע')[0].to,'פרשת השבוע')
assert.equal(e.suggest('אחדוס ישראל')[0].to,'אחדות ישראל')
assert.equal(e.suggest('ספירת העומר').length,0)
assert.equal(e.suggest('דיבור ברור לגמרי').length,0)
console.log('Domain pronunciation checks passed')
const S=require('./studio.js')
assert.deepEqual(S.wer('א ב ג','א ד ג ה'),{words:3,errors:2,sub:1,del:0,ins:1})
assert.equal(S.wer('מִלָּה, טובה','מלה טובה!').errors,0)
assert.equal(S.wer('א ב','א').del,1)
assert.equal(S.wer('','שלום'),null)
const read=S.reader([['בדיקה מקומית','בדיקה אישית']])
assert.equal(read('בדיקה מקומית, הרבע אומר.'),'בדיקה אישית, הרבי אומר.')
assert.equal(read('יש הרבה ספרים. הרבע הראשון.'),'יש הרבה ספרים. הרבע הראשון.')
assert.equal(read('הרבע. אומר מישהו אחר'),'הרבע. אומר מישהו אחר')
const raw={a:'אחד שני שלישי',t:12,stop:15,marks:[[10,100,0],[1050,1150,1],[2050,2200,0]]}
const diff=S.compare(raw.a,'אחד שניים שלישי')[0]
assert.equal(S.replacement(raw,diff),'אחד שניים שלישי')
assert.equal(S.replacement({...raw,text:'אחד שני שני'},diff),null)
assert.equal(S.validMarks(raw),true)
assert.deepEqual(S.merge([raw],{rows:[{...raw,a:'אחר',text:'הגהה'}]}),[raw])
assert.equal(S.merge([raw],{rows:[{...raw,text:'הגהה'}]})[0].text,'הגהה')
console.log('Word accuracy, contextual reading, alignment and draft checks passed')
