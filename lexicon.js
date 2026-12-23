// Derive proposals from aligned, short text differences. Never train on a proposal as if it were verified.
const Lexicon=(()=>{
const E=typeof module!=='undefined'?require('./engine.js'):Engine
const clean=s=>s.replace(/\[[^\]]*\]/g,' ').split(/\s+/).map(t=>t.replace(/^[^א-תa-z0-9]+|[^א-תa-z0-9]+$/gi,'')).filter(t=>t&&t.length<45)
function differences(left,right){
 const a=clean(left), b=clean(right), out=[]
 if(!a.length||!b.length||a.length>190||b.length>190)return out
 const A=a.map(E.norm), B=b.map(E.norm)
 const l=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1))
 for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)
  l[i][j]=A[i]===B[j]?1+l[i+1][j+1]:Math.max(l[i+1][j],l[i][j+1])
 let i=0,j=0,p=0,q=0
 function add(){
  if(i>p&&j>q&&i-p<=5&&j-q<=5){
   const x=a.slice(p,i).join(' '), y=b.slice(q,j).join(' ')
   if(!/[א-ת]/.test(x)||!/[א-ת]/.test(y)||Math.min(E.norm(x).length,E.norm(y).length)<3)return
   let u=E.key(x),v=E.key(y)
   if(u&&v&&E.dist(u,v)<=Math.max(1,Math.floor(Math.max(u.length,v.length)*.46)))out.push([x,y])
  }
 }
 while(i<a.length||j<b.length){
  if(i<a.length&&j<b.length&&A[i]===B[j]){add();p=++i;q=++j}
  else if(i<a.length&&(j===b.length||l[i+1][j]>=l[i][j+1]))i++
  else j++
 }
 add();return out
}
function extract(rows){
 const map=new Map()
 function note(from,to,t,kind){
  const id=E.norm(from)+'|'+E.norm(to)
  if(!E.norm(from)||id==='|'||from===to)return
  if(!map.has(id)&&map.size<1500)map.set(id,{from,to,t,kind,n:0})
  const hit=map.get(id);if(hit)hit.n++
 }
 for(let r of rows){
  if(!r.a||/חזרה חשודה|אין תמלול|שמע חלש/.test(r.a))continue
  const ref=r.ok&&r.text?r.text:r.b||r.second
  if(ref&&!/חזרה חשודה|אין תמלול|שמע חלש/.test(ref))
   for(const [x,y] of differences(r.a,ref))note(x,y,r.t,r.ok&&r.text?'הגהה':'שני נוסחים')
  for(const m of E.suggest(r.a))if(!ref||!E.norm(ref).includes(E.norm(m.to)))note(m.from,m.to,r.t,'מילון בסיסי')
 }
 return [...map.values()]
}
function terms(rows){
 const counts=new Map()
 for(const r of rows){
  const ref=r.ok&&r.text?r.text:r.b||r.second
  if(!ref||!r.a||/חזרה חשודה|אין תמלול|שמע חלש/.test(r.a+ref))continue
  const match=new Set(clean(ref).map(E.norm))
  for(const word of clean(r.a)){
   const id=E.norm(word)
   if(!/^[א-ת]{5,22}$/.test(id)||!match.has(id)||E.key(word).length<5)continue
   if(!counts.has(id)&&counts.size<2500)counts.set(id,{from:word,to:word,t:r.t,n:0,kind:'כתיב חוזר בשני נוסחים'})
   const hit=counts.get(id);if(hit)hit.n++
  }
 }
 return [...counts.values()]
}
function rank(records,words=false){
 const map=new Map()
 for(const r of records){
  for(const h of words?r.terms||[]:r.hits){
   const id=E.norm(h.from)+'|'+E.norm(h.to)
   if(!map.has(id))map.set(id,{...h,id,files:new Set(),speakers:new Set(),n:0,examples:[]})
   const item=map.get(id)
   item.files.add(r.id);if(r.speaker.trim())item.speakers.add(r.speaker.trim().toLowerCase())
   item.n+=h.n;item.examples.push({id:r.id,t:h.t,kind:h.kind})
  }
 }
 return [...map.values()].filter(x=>!words||x.files.size>=2).sort((x,y)=>y.speakers.size-x.speakers.size||y.files.size-x.files.size||y.n-x.n)
}
// Learn from raw, paired recognition only. Never feed edits, guesses or dictionary entries back as observations.
const cache=new WeakMap()
function evidence(rows){
 const prev=cache.get(rows)
 if(prev?.length===rows.length)return prev
 const agree=new Map(),dispute=new Map()
 const valid=w=>/^[א-ת]{5,24}$/.test(E.norm(w))&&E.key(w).length>=4
 const sample=rows.slice(0,4).map(r=>E.norm(r.a).slice(0,240)).join('/')
 for(const row of rows){
  const a=row.a,b=row.b||row.second
  if(!a||!b||/\[|◇|חזרה חשודה|אין תמלול|שמע חלש/.test(a+b))continue
  const right=new Set(clean(b).map(E.norm))
  for(const word of clean(a)){
   const id=E.norm(word)
   if(right.has(id)&&!agree.has(id)&&valid(word)&&agree.size<5000)agree.set(id,{word,t:row.t})
  }
  for(const [x,y] of differences(a,b)){
   if(/\s/.test(x+y)||!valid(x)||!valid(y)||E.dist(E.key(x),E.key(y))>1)continue
   const pair=[E.norm(x),E.norm(y)].sort().join('|')
   if(dispute.size<2000&&!dispute.has(pair))dispute.set(pair,{x,y,t:row.t})
  }
 }
 const result={agree,dispute,sample,length:rows.length}
 cache.set(rows,result)
 return result
}
function learn(records,decisions=[]){
 const seen=new Set(),groups=new Map(),matches=new Map(),blocked=new Set(),protectedWords=new Set()
 for(const d of decisions){
  const x=E.norm(d.from),y=E.norm(d.to)
  blocked.add([x,y].sort().join('|'))
  blocked.add(d.id.split('|').sort().join('|'))
  if(d.accept){protectedWords.add(x);protectedWords.add(y)}
 }
 const inputs=[]
 for(const rec of records){
  if(rec.state!=='done'||!rec.rows.length)continue
  const ev=evidence(rec.rows)
  if(!ev.sample||seen.has(ev.sample))continue
  seen.add(ev.sample)
  inputs.push({rec,ev})
  for(const [pair,d] of ev.dispute){
   if(blocked.has(pair))continue
   if(!groups.has(pair))groups.set(pair,[])
   groups.get(pair).push({rec,...d})
   for(const word of pair.split('|'))if(!matches.has(word))matches.set(word,[])
  }
 }
 for(const {rec,ev} of inputs)for(const [word,a] of ev.agree){
  matches.get(word)?.push({rec,...a})
 }
 const result=new Map(),ambiguous=new Set()
 for(const [pair,examples] of groups){
  const [x,y]=pair.split('|'),left=matches.get(x),right=matches.get(y)
  if((left.length>0)===(right.length>0))continue
  const from=left.length?y:x
  if(protectedWords.has(from))continue
  const ids=new Set(examples.map(e=>e.rec.id))
  const support=(left.length?left:right).filter(e=>!ids.has(e.rec.id))
  if(support.length<2)continue
  if(result.has(from)){ambiguous.add(from);continue}
  const src=examples[0],to=support[0].word
  const proof=[src,...support,...examples.slice(1)]
  result.set(from,{id:from+'|'+E.norm(to),from:E.norm(src.x)===from?src.x:src.y,to,
    n:proof.length,files:new Set(proof.map(e=>e.rec.id)),speakers:new Set(proof.map(e=>e.rec.speaker?.trim().toLowerCase()).filter(Boolean)),
    examples:proof.map(e=>({id:e.rec.id,t:e.t,kind:e.word?'הסכמה':'מחלוקת'})),
    kind:'הסכמה ב־'+support.length+' הקלטות נוספות'})
 }
 for(const key of ambiguous)result.delete(key)
 return [...result.values()].sort((a,b)=>b.speakers.size-a.speakers.size||b.files.size-a.files.size)
}
function supplement(text,hits,learned){
 if(!learned.size)return hits
 const list=hits.slice()
 for(const m of text.matchAll(/[א-ת\u0591-\u05bd׳״"']+/gu)){
  const rule=learned.get(E.norm(m[0]))
  if(!rule||list.some(x=>x.start<m.index+m[0].length&&m.index<x.start+x.from.length))continue
  const raw=m[0].replace(/^['"׳״]+|['"׳״]+$/g,'')
  list.push({from:raw,to:rule.to,start:m.index+m[0].indexOf(raw),learned:rule.kind})
 }
 return list.sort((a,b)=>a.start-b.start)
}
return {rank,differences,extract,terms,learn,supplement}
})()
if(typeof module!=='undefined')module.exports=Lexicon
