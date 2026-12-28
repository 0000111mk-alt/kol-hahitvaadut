'use strict'
// Align all hypotheses to the unchanged primary. A second speed or a sibling
// checkpoint cannot give a model family a second vote in the same column.
const Fusion=(()=>{
 const E=typeof Engine==='undefined'?require('./engine.js'):Engine
 const words=s=>String(s||'').trim().split(/\s+/u).filter(Boolean)
 const key=s=>words(s).map(E.norm).filter(Boolean).join(' ')
 const safe=s=>!!key(s)&&!/[0-9׀"'״׳\[\]]|(?:^|[^\p{L}])(?:אין|לא|אינו|אינה|בלי|איננו|ניט|נישט|קיין|אל|אחד|שני|שלוש|רבי|הרב|רב|בן|בת)(?!\p{L})/u.test(s)
 function family(name){
  const s=String(name||'').toLowerCase()
  if(/zip|זיפ/.test(s))return 'zip'
  if(/whisper|ivrit|^ct(large|yi|turbo)|large|turbo|tiny|base|yiddish/.test(s))return 'whisper'
  if(/scribe|elevenlabs/.test(s))return 'scribe'
  if(/gemini/.test(s))return 'gemini'
  if(/gpt|openai/.test(s))return 'gpt'
  return 'unknown'
 }
 function align(a,b){
  const A=a.map(E.norm),B=b.map(E.norm),n=A.length,m=B.length
  const cost=Array.from({length:n+1},(_,i)=>Uint16Array.from({length:m+1},(_,j)=>i+j))
  for(let i=1;i<=n;i++)for(let j=1;j<=m;j++)
   cost[i][j]=Math.min(cost[i-1][j-1]+(A[i-1]===B[j-1]?0:1),cost[i][j-1]+1,cost[i-1][j]+1)
  const result=Array(n*2+1).fill('')
  let i=n,j=m
  while(i||j){
   if(i&&j&&cost[i][j]===cost[i-1][j-1]+(A[i-1]===B[j-1]?0:1)){result[2*i-1]=b[--j];i--}
   else if(j&&cost[i][j]===1+cost[i][j-1])result[2*i]=(b[--j]+' '+result[2*i]).trim()
   else i--
  }
  return result
 }
 function evidence(lines){
  const context=new Map()
  for(const s of lines){
   const w=words(s).map(E.norm)
   for(let j=0;j<w.length;j++)for(const n of [2,3])if(j+n<=w.length){
    const k=w.slice(j,j+n).join(' ')
    context.set(k,(context.get(k)||0)+1)
   }
  }
  return (left,word,right)=>Math.min(3,(context.get(left+' '+word)||0)+(context.get(word+' '+right)||0)+2*(context.get([left,word,right].join(' '))||0))
 }
 function merge(sources,lines=[],dict=[]){
  const a=words(sources[0]?.text),votes=[],out=[],changes=[]
  if(!a.length||a.length>240)return null
  for(const s of sources){
   const b=words(s.text)
   if(!b.length||b.length>240||/^\s*\[/.test(s.text))continue
   votes.push({...s,family:family(s.engine),cols:align(a,b)})
  }
  if(votes.length<2||votes[0].text!==sources[0].text)return null
  const hint=evidence(lines),pairs=new Set(dict.map(([x,y])=>key(x)+'>'+key(y)))
  for(let i=0;i<=2*a.length;i++){
   const original=votes[0].cols[i],k=key(original),at=Math.floor(i/2)
   const groups=new Map(),ballots=new Map()
   for(const s of votes){
    const raw=s.cols[i],v=key(raw)
    if(!groups.has(v))groups.set(v,{raw,v,labels:new Set(),support:0})
    groups.get(v).labels.add(s.label)
    if(s.family==='unknown')continue
    if(!ballots.has(s.family))ballots.set(s.family,v)
    else if(ballots.get(s.family)!==v)ballots.set(s.family,null)
   }
   if(groups.size===1){if(original)out.push(original);continue}
   for(const v of ballots.values())if(v!==null)groups.get(v).support++
   const ranked=[...groups.values()]
   for(const g of ranked){
    g.context=hint(E.norm(a[at-1]||''),g.v,E.norm(a[at+(i%2)]||''))
    g.dict=pairs.has(k+'>'+g.v)
    g.sound=!!k&&E.key(k).length>=2&&E.key(k)===E.key(g.v)
    g.score=10*g.support+g.context+Number(g.dict)*2+Number(g.sound&&g.v!==k)
   }
   ranked.sort((x,y)=>y.score-x.score)
   const best=ranked[0],base=groups.get(k)
   const chosen=best.v!==k&&safe(original)&&safe(best.raw)&&
     ((best.support>=2&&best.support>ranked[1].support)||
      (best.support>=1&&best.support>=base.support&&best.score>ranked[1].score&&
       (best.dict||best.sound&&best.context>=2&&best.context>base.context)))
   const selection=chosen?best:base
   changes.push({col:i,at,original,ranked,selection})
   if(selection.raw)out.push(selection.raw)
  }
  return {changes,text:out.join(' '),source:a,channels:votes.length}
 }
 function rows(r,alt){
  return [{text:r.a,engine:r.engine,label:'מקור'},{text:r.b,engine:alt,label:alt||'השוואה'},
   {text:r.second,label:'האזנה נוספת'},...(r.passes||[]).map(p=>({...p,engine:r.engine})),
   ...(r.advice||[]).map(x=>({text:x.text,label:x.by,engine:x.by}))]
 }
 return {merge,rows,family,align}
})()
if(typeof module!=='undefined')module.exports=Fusion
