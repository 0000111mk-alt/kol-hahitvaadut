'use strict'
// Only this worker sees the imported corpus. A bounded inverted index retains rare anchors.
importScripts('engine.js?v=12')
const books=[
 ['Gen','בראשית','0526e5c9a5fb4d907847645f954ed3d1268fa69decbd872056cedd2668d86449'],
 ['Exod','שמות','04868367cdacb6ccdc61488e923e20f918172042e6437842a0621f63ac5b847f'],
 ['Lev','ויקרא','e21e70265c9ef500182f8ccb4f4e1186e5a79e1169d24cef23cc479baf07b191'],
 ['Num','במדבר','02e4febfcc027d10b3e35e4f091eae67a40d26f37b6254faac6b4af053fe4896'],
 ['Deut','דברים','04f8087442a1e67a631cd70f2ac4e42fe0a780ae132edb165a3a29f3f290358f']]
const lines=[],index=new Map(),loaded=new Set()
let wordCount=0
const word=s=>Engine.norm(s).replace(/^(יהוה|יי|ה)$/,'השם')
const words=s=>s.replace(/[־–—-]/gu,' ').split(/\s+/).map(word).filter(w=>w&&w.length<=50)
const sound=s=>s.replace(/[םןךףץ]/g,x=>'מנכפצ'['םןךףץ'.indexOf(x)]).replace(/[תסש]/g,'ס').replace(/[חכ]/g,'כ').replace(/ט/g,'ת').replace(/[אויועה]/g,'').replace(/(.)\1+/g,'$1')
function keys(w){
 const out=new Set()
 for(let i=0;i<w.length;i++){
  const s=sound(w[i])
  if(w[i].length>=4)out.add('='+w[i])
  if(s.length>=3)out.add('~'+s)
  if(i&&s.length>=1){
   const prev=sound(w[i-1])
   if(prev.length&&prev.length+s.length>=4)out.add(prev+'/'+s)
  }
 }
 return out
}
function add(title,text){
 if(wordCount>=750000)return
 const a=words(text.slice(0,16000000))
 for(let i=0;i<a.length&&wordCount<750000;i+=32){
  const w=a.slice(i,i+48)
  if(w.length<3)break
  const n=lines.length
  lines.push({title,text:i===0&&a.length<=48?text.slice(0,600):w.join(' ')})
  wordCount+=Math.min(32,w.length)
  for(const k of keys(w)){
   if(!index.has(k))index.set(k,[])
   const hits=index.get(k)
   if(hits&&hits.length<120)hits.push(n)
   else if(hits)index.set(k,null)
  }
  if(i+48>=a.length){wordCount+=Math.max(0,w.length-32);break}
 }
}
function align(a,b){
 const p=a.map(sound),q=b.map(sound)
 let prev=new Float32Array(b.length+1),best=0,end=0
 for(let i=0;i<a.length;i++){
  const row=new Float32Array(b.length+1)
  for(let j=0;j<b.length;j++){
   const match=a[i]===b[j]?a[i].length>=3?3:1.5:p[i].length>=2&&p[i]===q[j]?1.8:-1.35
   row[j+1]=Math.max(0,prev[j]+match,row[j]-1.5,prev[j+1]-1.5)
   if(row[j+1]>best){best=row[j+1];end=i}
  }
  prev=row
 }
 return {score:best,end}
}
function search(text){
 const a=words(text).slice(0,160),votes=new Map()
 for(const k of keys(a)){
  const bucket=index.get(k)
  if(bucket)for(const i of bucket)votes.set(i,(votes.get(i)||0)+(k.includes('/')?2:1)/Math.log2(bucket.length+2))
 }
 const result=[]
 for(const [i] of [...votes].sort((x,y)=>y[1]-x[1]).slice(0,50)){
  const row=lines[i],b=words(row.text)
  const {score}=align(a,b)
  if(score>=11)result.push({...row,score:Math.round(score*10)/10})
 }
 return result.sort((x,y)=>y.score-x.score).slice(0,3)
}
function parse(name,text){
 let num=0
 function line(s,title){
  if(typeof s==='string'&&s.trim())add(title||name+' · '+(++num),s.trim())
 }
 function visit(v,t,depth=0){
  if(depth>10||wordCount>=750000)return
  if(typeof v==='string')line(v,t)
  else if(Array.isArray(v))v.forEach((x,i)=>visit(x,t+' · '+(i+1),depth+1))
  else if(v&&typeof v==='object')visit(v.text??v.content??v.rows??v.a??v.paragraphs??v.pages,String(v.ref||v.title||t).slice(0,160),depth+1)
 }
 if(/\.json$/i.test(name))visit(JSON.parse(text),name)
 else if(/\.jsonl$/i.test(name))for(const s of text.split(/\r?\n/)){if(s.trim())visit(JSON.parse(s),name+' · '+(++num))}
 else for(const s of text.split(/\r?\n/))line(s)
}
async function torah(){
 for(const [code,name,digest] of books){
  if(loaded.has(code))continue
  const r=await fetch('https://raw.githubusercontent.com/openscriptures/morphhb/master/wlc/'+code+'.xml',{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45000)})
  if(!r.ok)throw Error()
  const bytes=await r.arrayBuffer()
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('')
  if(hash!==digest)throw Error()
  const xml=new TextDecoder().decode(bytes)
  for(const [,chapter,verse,body] of xml.matchAll(/<verse osisID="\w+\.(\d+)\.(\d+)"[^>]*>([\s\S]*?)<\/verse>/g)){
   const raw=body.replace(/<note\b[^>]*>[\s\S]*?<\/note>/g,'')
   const w=Array.from(raw.matchAll(/<w\b[^>]*>([^<]+)<\/w>/g),m=>Engine.norm(m[1]).replace(/יהוה/g,'ה׳'))
   add(name+' '+chapter+','+verse,w.join(' '))
  }
  loaded.add(code)
 }
}
let tasks=Promise.resolve()
onmessage=({data:d})=>{
 tasks=tasks.then(async()=>{
  const start=lines.length
  try{
   if(d.op==='search')return postMessage({id:d.id,hits:search(d.text)})
   if(d.op==='torah')await torah()
   if(d.op==='load'){
    for(const f of d.files){
     if(wordCount>=750000)break
     if(f.size>16*1024*1024)throw Error()
     parse(f.name,await f.text())
    }
   }
   postMessage({id:d.id,count:lines.length,wordCount,added:lines.length-start})
  }catch{postMessage({id:d.id,error:true,count:lines.length,wordCount})}
 })
}
