'use strict'
// At most one in-flight review and one block waiting. Every primary is saved before review.
// On reload, reconstruct the audio only for the unfinished part of a block.
function reviewLane({r,cfg,read,worker,save,stop,progress,profile}){
 const divisor=[1,2,4,8].includes(cfg.every)?cfg.every:4
 let block=[],pending=Promise.resolve(),failed=false
 async function check(chosen){
  const {line,pcm}=chosen
  if(stop()||failed)return
  try{
   const hits=await Learning.search(line.a)
   if(stop())return
   const speaker=profile.map(p=>p[1]).slice(0,16)
   const context=$('useHints').checked?[...speaker,...hits.slice(0,1).map(h=>h.text.slice(0,100))].join(' '):''
   const engine=cfg.reviewer
   const w=worker(engine==='zip'?'zip-review':engine)
   w.report=msg=>progress(msg+' · בדיקה במקביל')
   w.report('בדיקה חוזרת')
   let b
   if(Assist.native(engine)){
    b=await Assist.send(engine,AudioFlow.wav([pcm],pcm.length),w.abort.signal,line.a,context)
   }else{
    w.beam=4
    w.terms=$('useHints').checked?[...context.split(/\s+/).map(norm),...Assist.terms(line.a)].slice(0,180):[]
    b=await infer(w,pcm,engine,'he')
   }
   if(stop())return
   line.b=b||'[לא פוענח]'
   line.reviewer=engine
   line.reviewState='done'
   if(engine==='ctlarge')line.checkedLarge=true
   if(norm(line.b)!==norm(line.a)){
    line.reason='הבדלים בבדיקה הממוקדת'
    if(cfg.adopt&&engine!=='zip'&&Accent.acceptable(line.a,b)&&!line.ok&&(!line.text||line.text===line.reading)){
     line.machineDraft=read(b)
     line.text=line.machineDraft
    }
   }
   await save()
  }catch(e){
   if(stop())return
   failed=true
   r.notice='הבדיקה החוזרת נקטעה. התמלול המהיר נשמר. '+String(e.message||e).slice(0,125)
  }
 }
 async function issue(){
  if(!block.length||stop()||failed)return
  await pending
  if(stop()||failed)return
  const chosen=block[Accent.plan(block.map(x=>x.line),divisor)[0]]
  for(const x of block)x.line.reviewState=x===chosen?'pending':'skipped'
  block=[]
  await save()
  if(chosen)pending=check(chosen)
 }
 async function push(line,pcm){
  if(failed)return
  block.push({line,pcm})
  if(block.length===divisor)await issue()
 }
 async function resume(file,windows){
  for(const line of r.rows){
   if(stop()||failed)return
   if(!['pending','group'].includes(line.reviewState))continue
   let found=false
   for await(const pcm of windows(file,line.t,line.stop,()=>!stop(),false)){
    found=true
    if(line.reviewState==='pending'){await pending;pending=check({line,pcm})}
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
 return {push,resume,finish,settle:()=>pending}
}
