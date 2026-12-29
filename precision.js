'use strict'
// Private, non-generative decisions. Keep each recognizer's output unchanged.
// Thresholds rank work for another listen. None is a probability of correctness.
const Precision=(()=>{
 const E=typeof Engine==='undefined'?require('./engine.js'):Engine
 const S=typeof Studio==='undefined'?require('./studio.js'):Studio
 const C=typeof Context==='undefined'?require('./context.js'):Context
 const words=t=>String(t||'').split(/\s+/u).map(E.norm).filter(Boolean)
 const bad=s=>!s?.trim()||/^\s*\[/.test(s)
 const repeated=t=>/(.{5,55}?)\1{2,}/u.test(t)
 const protectedTokens=t=>words(t).filter(x=>/\d|^(?:לא|אל|אין|שלא|בלי|אינו|אינה|איננו|הן|אחד|אחת|שני|שתי|רב|הרב|רבי|הרבי|בן|ניט|נישט|קיין|איין)$/.test(x)).join(' ')
 function acoustic(pcm){
  if(!pcm?.length)return null
  const levels=[]
  let peak=0,clipped=0
  for(let i=0;i<pcm.length;i+=800){
   let energy=0
   const stop=Math.min(i+800,pcm.length)
   for(let j=i;j<stop;j++){
    const x=Math.abs(pcm[j])
    peak=Math.max(peak,x);energy+=x*x
    if(x>.999)clipped++
   }
   levels.push(Math.sqrt(energy/(stop-i)))
  }
  levels.sort((a,b)=>a-b)
  const low=levels[Math.floor(levels.length*.10)],high=levels[Math.floor(levels.length*.90)],flags=[]
  if(peak<.00001)flags.push('silence')
  else if(high<.006)flags.push('quiet')
  else if(low>.008&&high<2*low&&levels.length>=40)flags.push('steady')
  if(clipped/pcm.length>.001)flags.push('clipping')
  const db=x=>Math.round(200*Math.log10(Math.max(x,.000001)))/10
  return {peakDb:db(peak),p10Db:db(low),p90Db:db(high),clipped:clipped/pcm.length,flags}
 }
 function risk(r){
  const why=[],flags=r.acoustic?.flags||[],len=r.stop-r.t,s=r.signal
  if(r.ok||flags.includes('silence'))return {level:0,why}
  const n=words(r.a).length
  let level=0
  function add(v,reason){level+=v;why.push(reason)}
  if(bad(r.a))add(100,'לא התקבל נוסח למרות שיש אות שמע')
  if(repeated(r.a))add(50,'חזרה חריגה')
  if(len>=4&&n<.55*len)add(44,'מעט מילים ביחס לאורך')
  if(s?.count&&s.weak/s.count>=.1)add(Math.min(55,Math.round(180*s.weak/s.count)),'חלופות קרובות בזיהוי')
  if(flags.includes('clipping'))add(22,'עוצמה שקטמה את השמע')
  if(flags.includes('quiet'))add(24,'עוצמת הקלטה חלשה')
  if(flags.includes('steady'))add(15,'רעש מתמשך אפשרי')
  if(S.domainRisk(r.a))add(26,'מונח חסידי או תאריך')
  if(r.reading&&r.reading!==r.a)add(26,'שינוי מוצע לפי ההקשר')
  if(r.contextFlags?.length)add(32,r.contextFlags[0])
  if(r.flag)add(100,'סימון ידני')
  if(r.reason&&!level)add(30,r.reason)
  return {level,why}
 }
 function plan(lines,coverage){
  const ranked=lines.map((r,i)=>({i,...risk(r)})).filter(x=>!lines[x.i].ok&&!lines[x.i].acoustic?.flags?.includes('silence'))
  if(coverage==='all')return ranked.map(x=>x.i)
  // At least one check per block, plus all independent high-risk segments.
  const top=ranked.reduce((a,b)=>!a||b.level>a.level?b:a,null)
  return ranked.filter(x=>x===top||x.level>=25).map(x=>x.i)
 }
 function proposal(rows,i,dict=[],read=S.reader(dict)){
  const r=rows[i],text=r.a
  if(bad(text)||text.length>5000)return {text,changes:[],flags:[]}
  const near=(k,gap)=>gap>=0&&gap<=1&&!bad(rows[k]?.a)?rows[k].a:''
  const result=C.analyze(text,{dict,alternative:r.b||'',before:near(i-1,r.t-rows[i-1]?.stop),after:near(i+1,rows[i+1]?.t-r.stop)})
  const next=read(result.text)
  return {...result,text:next}
 }
 function enrich(rows,i,dict,read){
  const r=rows[i]
  if(!r||r.ok||bad(r.a))return
  const mutable=!Object.hasOwn(r,'text')||r.text===r.reading
  const p=proposal(rows,i,dict,read)
  r.contextFlags=p.flags.slice(0,4)
  if(p.text!==r.a){
   r.reading=p.text
   if(mutable)r.text=p.text
   r.contextReasons=[...new Set(p.changes.map(c=>c.reason).filter(Boolean))].slice(0,4)
  }
 }
 function agreement(a,b){
  const x=words(a),y=words(b)
  if(!x.length||!y.length||Math.max(x.length,y.length)>300)return 0
  return Math.max(0,1-E.dist(x,y)/Math.max(x.length,y.length))
 }
 function decide(r,read){
  const base=r.reading||r.a,b=r.b
  const agreementScore=agreement(base,b)
  const ans={agreement:Math.round(1000*agreementScore)/1000,why:'הנוסחים שונים',draft:''}
  if(bad(b)||repeated(b))return {...ans,why:'אין חלופה אמינה'}
  if(bad(r.a))return {...ans,why:'המנוע הנוסף מצא מילים בקטע חסר'}
  if(E.norm(base)===E.norm(b))return {...ans,why:'התאמה במילים'}
  const y=read(b),x=words(base),z=words(y)
  // Never silently fill a hole, change negation, digits, or accept an unrelated sentence.
  if(agreementScore<.68||protectedTokens(base)!==protectedTokens(y)||Math.abs(x.length-z.length)>Math.max(1,.18*x.length)||bad(y)||repeated(y))return ans
  const diffs=S.compare(base,y)
  if(!diffs.length||diffs.some(d=>d.hi-d.lo>4||/\d|[״׳"\[\]]/.test(d.from+d.to)))return ans
  return {...ans,draft:y,why:'חלופה קרובה עם הבדלים נקודתיים'}
 }
 function summary(rows){
  const t={checked:0,waiting:0,failed:0,similar:0,revised:0,quiet:0,missing:0,primaryTime:0,reviewTime:0}
  for(const r of rows){
   if(r.reviewState==='done')t.checked++
   if(['group','pending'].includes(r.reviewState))t.waiting++
   if(r.reviewState==='failed')t.failed++
   if(r.reviewState==='done'&&r.agreement===1)t.similar++
   if(r.acoustic?.flags?.includes('silence'))t.quiet++
   else if(bad(r.a))t.missing++
   if(r.reading&&r.reading!==r.a)t.revised++
   t.primaryTime+=Number(r.primaryMs)||0;t.reviewTime+=Number(r.reviewMs)||0
  }
  return t
 }
 return {acoustic,risk,plan,proposal,enrich,agreement,decide,summary}
})()
if(typeof module!=='undefined')module.exports=Precision
