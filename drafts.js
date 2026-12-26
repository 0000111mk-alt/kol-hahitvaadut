'use strict'
// No recordings, Drive tokens, or API settings in drafts. Keep the last working copy per queue item.
const Drafts=(()=>{
 let failed=false,serial=Promise.resolve()
 const open=new Promise((resolve,reject)=>{
  const req=indexedDB.open('kol-editor-drafts',1)
  req.onupgradeneeded=()=>req.result.createObjectStore('drafts')
  req.onsuccess=()=>resolve(req.result)
  req.onerror=()=>reject(req.error)
 })
 open.catch(()=>failed=true)
 function run(method,...args){
  const op=serial.then(async()=>{
   const db=await open
   return new Promise((resolve,reject)=>{
    const tx=db.transaction('drafts',method==='get'?'readonly':'readwrite')
    const req=tx.objectStore('drafts')[method](...args)
    tx.oncomplete=()=>resolve(req.result)
    tx.onabort=()=>reject(tx.error)
   })
  })
  serial=op.catch(()=>{failed=true})
  return op
 }
 let timer,pending
 function schedule(project){
  if(!project.collectionId||!project.draftKey)return
  if(pending&&pending!==project)flush()
  pending=project;clearTimeout(timer);timer=setTimeout(flush,400)
 }
 function flush(){
  clearTimeout(timer)
  if(pending){
   const d=pending;pending=null
   const data=structuredClone({speaker:d.speaker,rows:d.rows,at:d.at,alt:d.alt,altImported:d.altImported,key:d.draftKey})
   run('put',data,d.collectionId).catch(()=>{
    if(d===doc)$('status').textContent='שמירת הטיוטה נכשלה · ייצאו גיבוי'
   })
  }
  return serial
 }
 async function get(r){
  await flush()
  try{
   const draft=await run('get',r.id)
   return draft?.key&&draft.key===r.draftKey?draft:null
  }catch{return null}
 }
 async function remove(id){
  await flush()
  await (id?run('delete',id):run('clear'))
 }
 window.addEventListener('pagehide',flush)
 document.addEventListener('visibilitychange',()=>{if(document.hidden)flush()})
 return {get,remove,flush,schedule,failed:()=>failed}
})()
