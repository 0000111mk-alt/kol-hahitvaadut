'use strict'
const Learning=(()=>{
 const memoryKey='kol-pronunciation-v1'
 let history=[],worker=null,seq=0,hasCorpus=false,calls=new Map()
 try{
  const a=JSON.parse(localStorage.getItem(memoryKey)||'[]')
  if(Array.isArray(a))history=a
 }catch{}
 const speaker=()=>Accent.id(doc.speaker)
 const profile=name=>name?Accent.profile(history,name):[]
 const automatic=name=>profile(name).filter(d=>d.on).map(d=>[d.a,d.b])
 function saveHistory(entries){
  try{localStorage.setItem(memoryKey,JSON.stringify(entries))}
  catch{say('המילון לא נשמר. פנו מקום בדפדפן.');return false}
  history=entries;names();return true
 }
 function names(){
  const set=new Set(history.map(x=>x.name))
  $('voiceNames').replaceChildren(...Array.from(set,name=>new Option(name,name)))
 }
 function learn(r,manual=false,pairs=[]){
  const name=speaker()
  if(!name||doc.demo)return false
  const clip=doc.draftKey||doc.pronunciationId||(doc.pronunciationId=crypto.randomUUID())
  const keep=history.filter(e=>manual||e.manual||e.name!==name||e.clip!==clip||e.t!==r.t)
  if(!manual&&r.ok&&r.text&&r.text!==r.reading&&r.text!==r.b&&r.text!==r.machineDraft&&r.text!==r.second&&!r.passes?.some(p=>p.text===r.text)&&!r.advice?.some(p=>p.text===r.text)){
   pairs=Accent.corrections(r.a,r.text).filter(([x,y])=>!r.reading||!r.reading.includes(y))
  }
  if(pairs.length)keep.push({name,clip,t:r.t,pairs,manual})
  if(!pairs.length&&keep.length===history.length)return true
  return saveHistory(keep)
 }
 function showProfile(){
  const name=Accent.id($('profileName').value)
  $('voicePreview').replaceChildren()
  $('applyVoice').disabled=!name||name!==speaker()||!automatic(name).length||doc.demo
  const rows=profile(name),host=$('voiceRows')
  host.replaceChildren()
  $('voiceSummary').textContent=name?rows.filter(x=>x.on).length+' תיקונים פעילים · '+rows.filter(x=>!x.on).length+' בהמתנה או בסתירה':'הקלידו שם או בחרו דובר מהרשימה.'
  for(const row of rows){
   const line=node('div','','flex')
   const state=row.conflict?'סתירה · מושהה':row.on?'פעיל':'ממתין להקלטה נוספת'
   line.append(node('span',row.a+' ← '+row.b,'grow'),node('small',state+' · '+row.n+' הקלטות'))
   line.append(button('הסרה',()=>{
    saveHistory(history.map(e=>e.name!==name?e:{...e,pairs:e.pairs.filter(([a])=>Accent.key(a)!==Accent.key(row.a))}).filter(e=>e.pairs.length))
    showProfile()
   }))
   host.append(line)
  }
 }
 function manage(editor){
  $('profileName').value=editor?speaker():$('group').value
  $('applyVoice').hidden=!editor
  $('profileSave').textContent=editor?'שיוך לתמליל הנוכחי':'בחירה להקלטות חדשות'
  $('profileSave').onclick=()=>{
   const name=Accent.id($('profileName').value)
   if(editor){doc.speaker=name;LibraryLab.speakerFor(doc.collectionId,name);save();render();say(name?'ההגהות הבאות ישויכו לדובר '+name:'שיוך הדובר הוסר.')}
   else $('group').value=name
   $('profiles').close()
  }
  showProfile();show('profiles')
 }
 $('applyVoice').onclick=()=>{
  const host=$('voicePreview'),name=speaker(),changes=[]
  host.replaceChildren()
  if(!name||name!==Accent.id($('profileName').value)||doc.demo)return
  const apply=Studio.reader(automatic(name),false)
  for(const r of doc.rows){
   if(r.ok||r.text!=null&&r.text!==r.reading||r.machineDraft||gap(r))continue
   const s=body(r),next=apply(s)
   if(next!==s)changes.push({r,s,next})
  }
  host.append(node('p','נמצאו '+changes.length+' קטעים לשינוי. קטעים מאושרים ועריכות אישיות נשארים במקומם.'))
  if(!changes.length)return
  const selected=[]
  for(const {r,s,next} of changes){
   const label=node('label','','flex'),c=node('input')
   c.type='checkbox';c.checked=true
   const diff=Studio.compare(s,next).map(d=>d.from+' ← '+d.to).join(' · ')
   label.append(c,node('span',stamp(r.t)+' · '+(diff||next),'grow'))
   host.append(label);selected.push(c)
  }
  host.append(button('החלת השינויים המסומנים',()=>{
   if(speaker()!==name)return
   let n=0
   changes.forEach(({r,s,next},i)=>{
    if(!selected[i].checked||body(r)!==s||r.ok||!doc.rows.includes(r))return
    const history=r.history??=[]
    history.push({s,ok:false,original:r.text==null})
    if(history.length>8)history.shift()
    r.reading=next;r.text=next;n++
   })
   save();$('profiles').close();render();say('עודכנו '+n+' קטעים. אפשר לבטל בנפרד בכל קטע.')
  },'primary'))
 }
 $('profileName').oninput=showProfile
 $('speakerEdit').onclick=()=>manage(true)
 $('speakerSetup').onclick=()=>manage(false)
 $('forgetVoice').onclick=()=>{
  const name=Accent.id($('profileName').value)
  if(name&&confirm('למחוק את כל התיקונים המשויכים לדובר הזה?')){saveHistory(history.filter(e=>e.name!==name));showProfile()}
 }
 names()
 function reset(){
  worker?.terminate();worker=null;hasCorpus=false
  for(const resolve of calls.values())resolve({error:true})
  calls.clear()
  $('bookState').textContent='אין מקורות טעונים'
  $('sourceMatches').replaceChildren()
 }
 function request(msg){
  if(!worker){
   worker=new Worker('corpus.js?v=12')
   worker.onmessage=({data})=>{calls.get(data.id)?.(data);calls.delete(data.id)}
   worker.onerror=()=>{reset();$('bookState').textContent='טעינת האינדקס נכשלה'}
  }
  return new Promise(resolve=>{
   const id=++seq;calls.set(id,resolve)
   worker.postMessage({...msg,id})
  })
 }
 const search=async text=>hasCorpus?(await request({op:'search',text})).hits||[]:[]
 let check=0,timer
 function matches(){
  const host=$('sourceMatches'),r=current(),ticket=++check
  clearTimeout(timer);host.replaceChildren()
  $('matchBlock').hidden=!hasCorpus
  if(!hasCorpus)return
  timer=setTimeout(async()=>{
   const hits=await search(r.a)
   if(ticket!==check)return
   if(!hits.length){host.textContent='אין התאמה חזקה בקטע הזה.';return}
   for(const hit of hits){
    const p=node('p')
    p.append(node('b',hit.title),node('br'),document.createTextNode(hit.text))
    host.append(p)
    const d=Accent.quote(r.a,hit.text)
    if(!d)continue
    const controls=node('div','','flex')
    const hear=button('שמיעת הציטוט',()=>FocusDesk.listen(d.lo,d.hi))
    hear.disabled=!recording
    controls.append(hear,button('החלפת הציטוט בלבד',()=>{
     if(current()!==r)return
     const next=Studio.replacement(r,d)
     if(next==null)return say('הקטע כבר השתנה. בדקו אותו בעורך.')
     if(!confirm('להחליף את ״'+d.from+'״ בנוסח המקור ״'+d.to+'״?'))return
     edit.value=next;change();render()
    },'soft'))
    host.append(node('small','זוהה בתמליל · '+d.from),controls)
   }
  },100)
 }
 async function load(op,files){
  $('bookState').textContent='מכין אינדקס מקומי…'
  const r=await request({op,files})
  hasCorpus=r.count>0
  $('bookState').textContent=(r.error?'חלק מהמקורות לא נטענו. ':'')+(r.count||0).toLocaleString('he')+' קטעי מקור זמינים בלשונית זו'+(r.wordCount>=750000?' · הגעתם למגבלת האינדקס. הטעינה נעצרה.':'')
  if(current())matches()
 }
 $('pasteSource').onclick=()=>{
  const text=$('sourcePaste').value.trim()
  if(!text)return
  load('load',[new File([text],($('sourceName').value.trim()||'מקור מודבק')+'.txt')])
  $('sourcePaste').value='';$('sourceName').value=''
 }
 $('torahBooks').onclick=()=>load('torah')
 $('pickBooks').onclick=()=>$('localBooks').click()
 $('localBooks').onchange=e=>{const files=[...e.target.files];e.target.value='';if(files.length)load('load',files)}
 $('removeBooks').onclick=()=>{reset();matches()}
 function clear(){reset();saveHistory([])}
 return {learn,profile,automatic,search,matches,clear,speaker}
})()
