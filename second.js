'use strict'
// One review in flight, at most one small block queued. Primary rows and the plan
// are committed before a check. Recover by absolute sample ranges after a reload.
function reviewLane({r,cfg,read,worker,save,stop,progress,profile,dict=[]}){
 const divisor=cfg.precision?(cfg.coverage==='all'?1:3):[1,2,4,8].includes(cfg.every)?cfg.every:4
 let block=[],pending=Promise.resolve(),failed=false
 async function check(chosen){
  const {line,pcm}=chosen
  if(stop()||failed)return
  const start=performance.now()
  try{
   const use=$('useHints').checked
   const hits=use?await Learning.search(line.a):[]
   if(stop())return
   const speaker=profile.map(p=>p[1]).slice(0,16)
   const context=use?[...speaker,...hits.slice(0,1).map(h=>h.text.slice(0,100))].join(' '):''
   const engine=cfg.reviewer
   const w=worker(engine==='zip'?'zip-review':engine)
   w.report=msg=>progress(msg+' · בדיקה במקביל')
   w.report('בדיקה חוזרת')
   let b
   if(Assist.native(engine)){
    b=await Assist.send(engine,AudioFlow.wav([pcm],pcm.length),w.abort.signal,line.a,context)
   }else{
    w.beam=4
    w.terms=use?[...context.split(/\s+/).map(norm),...Assist.terms(line.a)].slice(0,180):[]
    b=await infer(w,pcm,engine,'he')
   }
   if(stop())return
   line.b=b||'[לא פוענח]'
   line.reviewer=engine
   line.reviewState='done'
   line.reviewMs=Math.round(performance.now()-start)
   if(engine==='ctlarge')line.checkedLarge=true
   if(cfg.precision){
    Precision.enrich(r.rows,r.rows.indexOf(line),dict,read)
    const decision=Precision.decide(line,read)
    line.agreement=decision.agreement
    line.reviewSummary=decision.why
    if(decision.agreement!==1)line.reason=decision.why
    if(cfg.adopt&&decision.draft&&!line.ok&&(!Object.hasOwn(line,'text')||line.text===line.reading)){
     line.machineDraft=decision.draft;line.text=decision.draft
    }
   }else if(norm(line.b)!==norm(line.a)){
    line.reason='הבדלים בבדיקה הממוקדת'
    if(cfg.adopt&&engine!=='zip'&&Accent.acceptable(line.a,b)&&!line.ok&&(!Object.hasOwn(line,'text')||line.text===line.reading)){
     line.machineDraft=read(b)
     line.text=line.machineDraft
    }
   }
   await save()
  }catch(e){
   if(stop())return
   failed=true
   line.reviewState='pending'
   r.notice='הבדיקה החוזרת נקטעה. התמלול המהיר נשמר. '+String(e.message||e).slice(0,125)
  }
 }
 async function issue(){
  if(!block.length||stop())return
  const lines=block.map(x=>x.line)
  const selected=cfg.precision?Precision.plan(lines,cfg.coverage):Accent.plan(lines,divisor)
  const chosen=block.filter((x,i)=>selected.includes(i))
  for(const x of block)x.line.reviewState=chosen.includes(x)?'pending':'skipped'
  block=[]
  await save()
  for(const x of chosen){
   await pending
   if(stop()||failed)return
   pending=check(x)
  }
 }
 async function push(line,pcm){
  block.push({line,pcm})
  if(block.length===divisor)await issue()
 }
 async function resume(file,windows){
  for(const line of r.rows){
   if(stop()||failed)return
   if(!['pending','group'].includes(line.reviewState))continue
   let found=false
   for await(const pcm of windows(file,line.t,line.stop,()=>!stop(),false)){
    if(Math.abs((line.stop-line.t)*16000-pcm.length)>1)throw Error('אורך קטע הבדיקה השתנה. חברו שוב את קובץ המקור.')
    found=true
    if(line.reviewState==='pending'){await pending;if(stop()||failed)return;pending=check({line,pcm})}
    else await push(line,pcm)
    break
   }
   if(!found&&!stop())throw Error('חסר שמע לבדיקה חוזרת')
  }
 }
 async function finish(){
  await issue();await pending
  if(failed)throw Error('בדיקה חלקית · ניתן להמשיך בלי לתמלל שוב')
 }
 return {push,resume,finish,settle:()=>pending,failed:()=>failed}
}
if(typeof module!=='undefined')module.exports=reviewLane
