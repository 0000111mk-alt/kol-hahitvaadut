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
return {rank,differences,extract,terms}
})()
if(typeof module!=='undefined')module.exports=Lexicon
