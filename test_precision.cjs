'use strict'
const assert=require('node:assert/strict')
const P=require('./precision.js'),A=require('./accent.js'),S=require('./studio.js'),E=require('./engine.js')
const read=S.reader(),make=(a,i=0)=>({t:i*4,stop:(i+1)*4,a})
const silence=P.acoustic(new Float32Array(64000))
const faint=P.acoustic(new Float32Array(64000).fill(.002))
const clip=P.acoustic(new Float32Array(64000).fill(1))
assert.deepEqual(silence.flags,['silence'])
assert(faint.flags.includes('quiet'))
assert(clip.flags.includes('clipping'))
assert.equal(P.acoustic(null),null)
const missing=make('[לא פוענח]'), approved={...missing,ok:true}, quiet={...missing,acoustic:silence}
const good=make('הדברים שנאמרו כאן צריכים לימוד')
const uncertain={...good,signal:{count:10,weak:3}}
assert.deepEqual(P.plan([good,uncertain,missing]),[1,2])
assert.deepEqual(P.plan([good,uncertain,missing],'all'),[0,1,2])
assert.deepEqual(P.plan([quiet,approved],'all'),[])
assert.deepEqual(P.plan([good,good,good]),[0])
assert.deepEqual(A.plan([approved,quiet,missing],4),[2])
assert.equal(P.agreement('תּוֹרָה אחת','תורה אחת.'),1)
assert.equal(P.agreement('',''),0)
assert.equal(P.agreement('מילה אחרת','מילה טובה'),.5)
for(const [a,b] of [['לא','כן'],['הרבי','האורח'],['30','31'],['ניט','דאס'],['שני','אחרים']]){
 const f=x=>'כך היה כתוב בספר כי '+x+' בא לכאן היום'
 assert.equal(P.decide({a:f(a),b:f(b)},read).draft,'')
}
assert(!P.decide({...missing,b:good.a},read).draft)
assert(!P.decide({...good,b:'מילה אחת '.repeat(6)},read).draft)
assert(!P.decide({...good,b:'אחר לגמרי'},read).draft)
const rows=[make('שיחס קוידש'),{...make('שיחס קוידש',1),text:'ידני'},{...make('שיחס קוידש',2),ok:true}]
rows.forEach((r,i)=>P.enrich(rows,i,[],read))
assert.equal(rows[0].text,'שיחות קודש')
assert.equal(rows[1].text,'ידני')
assert(!rows[2].text)
globalThis.Precision=P
globalThis.Accent=A
globalThis.norm=E.norm
globalThis.$=()=>({checked:false})
globalThis.Assist={native:()=>false}
const lane=require('./second.js')
async function run(){
 let count=0,active=0,saves=0
 const rows=[{...missing},{...good},{...uncertain},{...good}]
 const r={rows},cfg={precision:true,coverage:'adaptive',reviewer:'ivrit',adopt:true}
 const setup=()=>lane({r,cfg,read,worker:()=>({}),save:async()=>saves++,stop:()=>false,progress:()=>{},profile:[]})
 globalThis.infer=async()=>{assert.equal(active++,0);await Promise.resolve();active--;count++;return good.a}
 let l=setup()
 for(const row of rows)await l.push(row,new Float32Array(64000))
 await l.finish()
 assert.deepEqual(rows.map(x=>x.reviewState),['done','skipped','done','done'])
 assert.equal(count,3);assert(saves>=5)
 assert(!rows[0].text)
 const last={...good,t:16,stop:20};rows.push(last)
 globalThis.infer=async()=>{throw Error('Model unavailable')}
 l=setup();await l.push(last,new Float32Array(64000))
 await assert.rejects(l.finish());assert(l.failed())
 assert.equal(last.reviewState,'pending');assert.equal(last.a,good.a)
 globalThis.infer=async()=>{count++;return good.a}
 l=setup()
 await l.resume(null,async function*(file,t,end){assert.equal(t,16);yield new Float32Array((end-t)*16000)})
 await l.finish();assert.equal(count,4);assert.equal(last.reviewState,'done')
 assert.equal(P.summary(rows).checked,4)
 console.log('Precision risk, protection, queue, failure and resume passed')
}
run().catch(e=>{console.error(e);process.exitCode=1})

const B=require('./parallel-text.js')
const check=(raw,ref)=>B.build(ref).match(raw)
const f=x=>'בתוך דברי המאמר '+x+' מובא הטעם לכך'
assert.equal(check(f('היבנו'),f('הבנו')).next,f('הבנו'))
assert.equal(check(f('היבנו'),f('הבנו')+' '+f('מצאנו')),null)
assert.equal(check(f('לא'),f('אכן')),null)
assert.equal(check(f('42'),f('23')),null)
assert.equal(check(f('ארבע מילים שונות לגמרי'),f('אחת')),null)
assert.equal(check(f('הבנו'),f('הָבַנוּ')),null)
assert.equal(check('מובא טעם לכך','מובא הטעם לכך'),null)
assert.throws(()=>B.build('x'.repeat(1500001)))
