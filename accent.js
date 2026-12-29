'use strict'
// Pronunciation memory contains explicit text corrections, never voiceprints.
const Accent=(()=>{
 const S=typeof Studio==='undefined'?require('./studio.js'):Studio
 const E=typeof Engine==='undefined'?require('./engine.js'):Engine
 const id=s=>String(s||'').trim().normalize('NFC').replace(/\s+/g,' ').slice(0,70)
 const clean=s=>s.replace(/^[^א-תa-z0-9]+|[^א-תa-z0-9]+$/gi,'').trim()
 const key=s=>s.split(/\s+/).map(E.norm).join(' ')
 const usable=s=>typeof s==='string'&&s.length<=80&&s.trim().split(/\s+/).length<=5&&/[א-ת]/.test(s)&&!/[\[\]\n]/.test(s)
 function corrections(a,b){
  if(!a||!b||a===b||Math.max(a.length,b.length)>4*Math.min(a.length,b.length))return []
  return S.compare(a,b).map(d=>[clean(d.from),clean(d.to)]).filter(([x,y])=>usable(x)&&usable(y)&&key(x)!==key(y)&&E.norm(x).length>=3)
 }
 function profile(history,who){
  const grouped=new Map()
  if(id(who))for(const entry of history){
   if(entry.name!==id(who))continue
   for(const [a,b] of entry.pairs){
    if(!usable(a)||!usable(b))continue
    const k=key(a),to=key(b)
    if(!grouped.has(k))grouped.set(k,new Map())
    const choices=grouped.get(k)
    if(!choices.has(to))choices.set(to,{a,b,votes:new Set(),manual:false})
    const row=choices.get(to)
    row.votes.add(entry.clip);row.manual||=entry.manual
   }
  }
  return Array.from(grouped.values(),m=>{
   const {a,b,votes,manual}=Array.from(m.values()).sort((x,y)=>y.votes.size-x.votes.size)[0]
   return {a,b,n:votes.size,conflict:m.size>1,on:m.size===1&&(!!manual||votes.size>=2)}
  }).sort((a,b)=>b.n-a.n)
 }
 function rank(r){
  const s=r.signal
  if(r.ok||r.acoustic?.flags?.includes('silence'))return -1
  if(!r.a?.trim()||/^\[לא פוענח/.test(r.a))return 3
  if(/^\[/.test(r.a)||r.stop-r.t<2)return -1
  const ratio=s?.count?Math.min(1,s.weak/s.count):0
  const sparse=r.stop-r.t>=10&&r.a.split(/\s+/).length<(r.stop-r.t)*.55
  return ratio+(S.domainRisk(r.a) ? .20 : 0)+(sparse ? .18 : 0)+(/(.{5,40}?)\1{2,}/u.test(r.a) ? .15 : 0)
 }
 function plan(rows,divisor){
  const out=[]
  for(let i=0;i<rows.length;i+=divisor){
   let best=-1,top=-1
   for(let j=i;j<Math.min(rows.length,i+divisor);j++){
    const score=rank(rows[j])
    if(score>top){top=score;best=j}
   }
   if(best>=0)out.push(best)
  }
  return out
 }
 // Reject conspicuous hallucinations and retain the original alongside every draft.
 function acceptable(first,second){
  if(!second||/^\[/.test(second)||/(.{4,32}?)\1{3,}/u.test(second))return false
  const a=S.tokens(first).map(t=>t.n).filter(Boolean),b=S.tokens(second).map(t=>t.n).filter(Boolean)
  if(!a.length||b.length<a.length*.62||b.length>a.length*1.55)return false
  const common=new Set(a)
  return b.filter(x=>common.has(x)).length>=b.length*.48
 }
 // A source may replace only a span with explicit boundary anchors and internal agreement.
 function quote(text,source){
  const a=S.tokens(text),b=S.tokens(source)
  if(b.length<6||b.length>45||a.length>240)return null
  const canon=w=>w.n.replace(/^(?:יהוה|יי|ה)$/,'השם').replace(/[וי]+/g,'')
  const target=b.map(canon)
  const found=[]
  for(let lo=0;lo<=a.length-5;lo++){
   if(!target[0]||a[lo].n!==b[0].n)continue
   for(let hi=lo+Math.max(5,Math.floor(.7*b.length));hi<=Math.min(a.length,lo+Math.ceil(b.length*1.35));hi++){
    if(!target.at(-1)||a[hi-1].n!==b.at(-1).n)continue
    const raw=a.slice(lo,hi).map(canon)
    const dp=new Uint16Array(target.length+1)
    for(const w of raw){
     let prev=0
     for(let i=1;i<dp.length;i++){
      const old=dp[i]
      dp[i]=w&&w===target[i-1]?prev+1:Math.max(dp[i-1],old)
      prev=old
     }
    }
    const score=dp.at(-1)
    if(score<Math.max(4,b.length*.48))continue
    const start=a[lo].at,end=a[hi-1].at+a[hi-1].raw.length
    const from=text.slice(start,end)
    const to=from.match(/^[^א-תa-z0-9]*/i)[0]+source.trim().replace(/[.,!?;:]+$/,'')+(from.match(/[.,!?;:]+$/)?.[0]||'')
    if(key(from)!==key(to))found.push({start,end,from,to,lo,hi})
   }
  }
  return found.length===1?found[0]:null
 }
 return {quote,id,key,profile,corrections,rank,plan,acceptable}
})()
if(typeof module!=='undefined')module.exports=Accent
