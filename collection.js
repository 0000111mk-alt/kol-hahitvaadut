'use strict'
const LibraryLab=(()=>{
 const files=new Map(),records=new Map(),decisions=new Map()
 let workers=[],cancelled=false,qPage=0,lPage=0,listenURL='',seq=0
 let storageError=false
 const status=s=>$('batchStatus').textContent=s+(storageError?' · השמירה נכשלה. ייצאו גיבוי ופנו מקום.':'')
 const DB=new Promise((resolve,reject)=>{
  const req=indexedDB.open('kol-collection-v1',1)
  req.onupgradeneeded=()=>{for(const k of ['clips','lexicon'])req.result.createObjectStore(k)}
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)
 })
 async function db(name,action,...args){
  const conn=await DB
  return new Promise((resolve,reject)=>{
   const tx=conn.transaction(name,action==='getAll'?'readonly':'readwrite')
   const req=tx.objectStore(name)[action](...args)
   tx.oncomplete=()=>resolve(req.result);tx.onabort=()=>reject(tx.error)
  })
 }
 function warning(){storageError=true;status('שגיאת אחסון בדפדפן')}
 function persist(r){return db('clips','put',r,r.id).catch(warning)}
 let learned=[]
 function updateLearning(){
  learned=Lexicon.learn(records.values(),decisions.values())
  inferred=$('autoLearn').checked?new Map(learned.map(a=>[norm(a.from),a])):new Map()
  $('learnCount').textContent=learned.length===1?'הצעה אחת שנלמדה מהאוסף':learned.length+' הצעות שנלמדו מהאוסף'
  proposals()
 }
 $('autoLearn').onchange=()=>{try{localStorage.setItem('kol:auto',String($('autoLearn').checked))}catch{}updateLearning()}
 try{$('autoLearn').checked=localStorage.getItem('kol:auto')!=='false'}catch{}
 const sync=()=>{sharedTerms=[...decisions.values()].filter(r=>r.accept).map(r=>[r.from,r.to]);updateLearning()}
 function init(){
  return Promise.all([db('clips','getAll'),db('lexicon','getAll')]).then(([cs,ds])=>{
   for(let r of cs){if(r.state==='running')r.state='paused';records.set(r.id,r)}
   for(let d of ds)decisions.set(d.id,d)
   sync()
  }).catch(warning)
 }
 const profiles={precision:['zip','','he'],boost:['ctzip','','he'],parallel:['zip','','he'],context:['zip','','he'],triple:['zip','','he'],smart:['zip','ctlarge','he'],ctfast:['ctfast','','he'],ctlarge:['ctlarge','','he'],ctyifull:['ctyifull','','yi'],ctyi:['ctyi','','yi'],quality:['ivrit','zip','he'],fast:['zip','','he'],mixed:['zip','yit','he'],yiddish:['yit','','yi']}
 const settings=['primaryModel','otherModel','spoken']
 function configure(){
  if($('preset').value==='parallel')$('primaryModel').value=$('firstEngine').value
  const a=$('primaryModel').value,other=$('otherModel')
  for(const option of other.options){
   const m=option.value
   option.disabled=!!m&&(m===a||heavyModel(a)&&heavyModel(m))
  }
  if(other.selectedOptions[0]?.disabled)other.value=''
  const b=other.value
  const heavy=[a,b].some(heavyModel)
  const mismatch=b&&(languageFor(a)||$('spoken').value)!==(languageFor(b)||$('spoken').value)
  const fixed=!!(languageFor(a)&&(!b||languageFor(b)))
  $('spoken').closest('label').hidden=fixed
  $('spoken').disabled=batchActive||fixed
  if(fixed&&!mismatch)$('spoken').value=languageFor(a)
  if(heavy)$('slots').value='1'
  $('slots').disabled=batchActive||heavy
  $('preset').disabled=batchActive
  let note='הורדה ראשונית · '+[a,b].filter(Boolean).map(modelSize).join(' + ')
  if(heavy)note+=' · נדרשים כמה ג״ב בזיכרון'
  if(mismatch)note+=' · כל מנוע מפיק נוסח בשפה שלו'
  if(!b)note+=' · מנוע יחיד, ללא השוואה'
  if(a==='yit'&&!b)note='תמלול ביידיש · '+note
  if($('preset').value==='context')note='Zipformer · כ־73 מ״ב. טיוטה עם תיקוני מילון אוטומטיים, כולל המילון האישי. המקור נשמר להשוואה. יש לבדוק את התיקונים.'
  if($('preset').value==='smart')note='Zipformer · כ־73 מ״ב. ספקות ייבדקו ב־Large אם חובר, או בחזרה על Zipformer בקצב שונה.'
  if($('preset').value==='triple')note='Zipformer · כ־73 מ״ב. כל קטע יפוענח בשלושה קצבים, באותו מנוע במכשיר. העיבוד אורך יותר זמן.'
  const precision=$('preset').value==='precision'
  $('precisionOptions').hidden=!precision
  if(precision){
   $('slots').value='1';$('slots').disabled=true
   const engine=$('precisionModel').value
   note='Zipformer מתמלל ומילון ההקשר מציע תיקונים. '+($('precisionScope').value==='all'?'המנוע השני בודק כל קטע עם שמע. ':'המנוע השני בודק קטעים חשודים ולפחות קטע אחד מכל שלושה שיש בהם שמע. ')+(engine==='ivrit'?'הורדה ראשונה כ־1.2 ג״ב. נדרשים כמה ג״ב בזיכרון. בזמן עיבוד ארכיון כבד מומלץ להמתין לסיומו.':modelSize(engine)+' · נדרש חיבור למנוע המקומי.')
  }
  for(const id of ['precisionModel','precisionScope','precisionAdopt'])$(id).disabled=batchActive
  const parallel=$('preset').value==='parallel'
  $('parallelOptions').hidden=!parallel
  const reviewer=$('reviewEngine').value
  $('adoptBox').hidden=reviewer==='zip'
  for(const id of ['firstEngine','reviewEngine','reviewEvery','adoptDraft'])$(id).disabled=batchActive
  if(parallel){
   $('slots').value='1';$('slots').disabled=true
   note='Zipformer מתמלל ברצף. הקטע עם הכי הרבה ספקות בכל קבוצה נבדק במקביל, גם בקבוצה האחרונה. '+(reviewer==='zip'?'אותו מודל עם חלופות ורמזים.':reviewer==='ivrit'?'הורדת Turbo כ־1.1 ג״ב, דרושים כמה ג״ב בזיכרון.':'נדרש חיבור למנוע המקומי. בהפעלה ראשונה יורד מודל נוסף.')
  }
  if($('preset').value==='boost')note='Zipformer מהיר במחשב · מילון הדובר ותיקוני הקשר יוצרים טיוטה לצד המקור.'
  if(a==='ctzip')note+=' נדרשת ערכת ארכיון עדכנית עם connect.cmd וחיבור בקוד.'
  $('modeNote').textContent=note
 }
 $('precisionModel').onchange=$('precisionScope').onchange=$('firstEngine').onchange=$('reviewEngine').onchange=configure
 $('preset').onchange=()=>{
  profiles[$('preset').value]?.forEach((v,i)=>$(settings[i]).value=v)
  configure()
 }
 for(const id of settings)$(id).onchange=()=>{$('preset').value='custom';configure()}
 $('preset').onchange()
 const ready=init()
 ready.then(refresh)
 function expand(on){
  $('advanced').hidden=!on;$('tuning').setAttribute('aria-expanded',String(on))
 }
 $('tuning').onclick=()=>expand($('advanced').hidden)
 $('preset').addEventListener('change',()=>{if($('preset').value==='custom')expand(true)})
 $('workshop').onclick=()=>$('lab').scrollIntoView()
 $('goEditor').onclick=()=>revealEditor()
 const drop=$('dropzone')
 for(const type of ['dragover','drop','dragleave'])drop.addEventListener(type,e=>{
  e.preventDefault()
  if(type==='dragleave'&&drop.contains(e.relatedTarget))return
  drop.classList.toggle('drag',type==='dragover'&&!batchActive)
  if(type==='drop')local([...e.dataTransfer.files])
 })
 for(const type of ['dragover','drop'])window.addEventListener(type,e=>{
  if(e.dataTransfer?.types.includes('Files'))e.preventDefault()
 })
 const missing=r=>r.kind==='local'&&!files.has(r.id)
 const pending=r=>r.state!=='done'&&r.kind!=='editor'
 const live=new Map()
 function phase(r,text){
  const view=live.get(r.id)
  if(!view)return
  view.text=text;view.changed=Date.now()
  updateClock(view)
 }
 function updateClock(view){
  if(!view.element)return
  const now=Date.now()
  const speed=view.begin&&view.elapsed>view.offset?(view.elapsed-view.offset)*1000/(now-view.begin):0
  const rate=speed>0&&isFinite(speed)?' · קצב משוער פי '+speed.toFixed(1):''
  const remaining=speed&&view.total>view.elapsed?' · נותרו כ־'+stamp((view.total-view.elapsed)/speed):''
  view.element.textContent=view.text+rate+remaining+' · זמן שחלף '+stamp((now-view.start)/1000)+
   (now-view.changed>120000?' · אין עדכון כבר שתי דקות. אפשר לעצור ולשמור.':'')
 }
 function reconnect(r){
  const input=$('relink');input.value=''
  input.onchange=()=>{
   const f=input.files[0]
   if(!f||busy())return
   if(!r.id.startsWith('local:'+identify(f)+'|'))return status('הקובץ שונה מהמקור. בחרו את אותו קובץ או הוסיפו הקלטה חדשה.')
   files.set(r.id,f)
   if(r.state==='error'){r.state=r.rows.length?'paused':'new';r.error='';persist(r)}
   queue();status('הקובץ חובר מחדש.')
  }
  input.click()
 }
 const busy=()=>{if(!batchActive)return false;status('יש לעצור את ההאזנה לפני שינוי האוסף.');return true}
 const page=(host,arr,no,go)=>{
  const size=14,max=Math.max(0,Math.ceil(arr.length/size)-1),p=Math.min(no,max)
  host.replaceChildren()
  if(max){
   const back=button('הקודם',()=>go(p-1)),next=button('הבא',()=>go(p+1))
   back.disabled=!p;next.disabled=p===max
   host.append(back,node('span',(p+1)+' / '+(max+1)),next)
  }
  return arr.slice(p*size,p*size+size)
 }
 const state={new:'ממתין',paused:'נעצר',running:'בעיבוד',done:'הושלם',error:'שגיאה'}
 function queue(){
  const all=[...records.values()],el=$('queue');el.replaceChildren()
  if(batchActive)all.sort((a,b)=>Number(live.has(b.id))-Number(live.has(a.id)))
  $('total').textContent=all.length
  $('lab').classList.toggle('filled',!!all.length)
  if(!all.length){
   const empty=node('div','','empty flex')
   empty.append($('workshop').querySelector('svg').cloneNode(true),node('span','כאן יופיעו ההקלטות שתוסיפו','grow'))
   if($('editor').hidden)empty.append(button('התנסות בתמליל לדוגמה',()=>$('demo').click(),'link'))
   el.append(empty)
  }
  for(const r of page($('qMore'),all,qPage,v=>{qPage=v;queue()})){
   const row=node('div','','song'),top=node('div','','songtop flex'),meta=node('div','','meta grow')
   const name=node('bdi',r.name,'filename')
   name.dir='auto';name.title=r.name
   const elapsed=r.rows.at(-1)?.stop
   const sampleDone=r.state==='done'&&r.settings?.span&&elapsed>=r.settings.span
   const offline=missing(r),view=live.get(r.id)
   const badge=node('span',offline&&pending(r)?'נדרש חיבור':sampleDone?'הדגימה מוכנה':state[r.state],'badge '+(offline&&pending(r)?'disconnected':r.state))
   const icon=node('span','','fileicon')
   icon.append($(r.kind==='editor'?'workshop':'dropzone').querySelector('svg.ic').cloneNode(true))
   const origin=r.kind==='editor'?'תמליל':r.kind==='drive'?'Google Drive':'מחשב'
   const duration=elapsed?stamp(elapsed):''
   const detail=[origin,r.speaker,r.rows.length?(r.rows.length===1?'קטע אחד':r.rows.length+' קטעים'):'',duration&&('תומללו '+duration),r.hits.length?r.hits.length+' הצעות':'']
   if(r.rows.some(x=>x.passes?.length))detail.push('בדיקה חוזרת בדפדפן · '+r.rows.filter(x=>x.passes?.length).length)
   if(r.settings?.precision){
    const metrics=Precision.summary(r.rows)
    detail.push('בדיקה ב־'+choiceNames[r.settings.reviewer]+' · '+metrics.checked+' הושלמו · '+metrics.waiting+' ממתינים')
    if(metrics.revised)detail.push(metrics.revised+' קטעים עם תיקוני הקשר')
    if(metrics.checked&&metrics.reviewTime)detail.push('זמן בדיקות מצטבר '+stamp(metrics.reviewTime/1000))
    if(metrics.missing)detail.push(metrics.missing+' ללא פענוח ראשוני')
   }else if(r.settings?.parallel)detail.push('בדיקה ממוקדת · הושלמו '+r.rows.filter(x=>x.reviewState==='done').length+' · ממתינים '+r.rows.filter(x=>x.reviewState==='pending').length)
   if(r.settings?.smart&&r.rows.length)detail.push('ספקות '+r.rows.filter(x=>x.reason).length+' · נבדקו ב־Large '+r.rows.filter(x=>x.b!=null).length)
   if(!r.notice&&r.rows.length&&r.settings&&pending(r))detail.push([r.settings.model,r.settings.second].filter(Boolean).map(m=>choiceNames[m]).join(' + '))
   meta.append(name,node('small',detail.filter(Boolean).join(' · ')))
   top.append(icon,meta,badge)
   row.append(top)
   if(!batchActive){
    if(offline)top.append(button('חיבור מחדש',()=>reconnect(r),'soft'))
    if(r.rows.length)top.append(button('לעורך',()=>openRecord(r),'soft'))
    if(sampleDone&&r.kind!=='editor')top.append(button('המשך עד הסוף',async()=>{
     r.settings.span=0;r.state='paused';await persist(r);queue()
     status('ההקלטה מוכנה להמשך באותם מנועים. לחצו על ״התחלת תמלול״ להמשך התור.')
    }))
    const more=node('div','','more flex');more.hidden=true
    const toggle=button('•••',()=>{more.hidden=!more.hidden;toggle.setAttribute('aria-expanded',String(!more.hidden))},'bare dots')
    toggle.setAttribute('aria-label','פעולות נוספות עבור '+r.name);toggle.setAttribute('aria-expanded','false')
    top.append(toggle)
    const speaker=node('input');speaker.autocomplete='off';speaker.value=r.speaker;speaker.placeholder='שם הדובר';speaker.maxLength=70;speaker.setAttribute('aria-label','דובר בקובץ '+r.name)
    speaker.onchange=()=>{r.speaker=speaker.value.trim();if(doc.collectionId===r.id){doc.speaker=r.speaker;save();render()}persist(r);updateLearning();lex();detail[1]=r.speaker;meta.lastChild.textContent=detail.filter(Boolean).join(' · ')}
    more.append(speaker)
    if(r.settings?.parallel&&r.rows.some(x=>['pending','group'].includes(x.reviewState))){
     top.append(button('המשך בלי בדיקה נוספת',async()=>{
      if(batchActive||!confirm('לשמור את מה שכבר נבדק ולהמשיך בקובץ הזה רק עם המנוע הראשי?'))return
      for(const line of r.rows)if(['pending','group'].includes(line.reviewState))line.reviewState='skipped'
      Object.assign(r.settings,{parallel:false,precision:false,reviewer:''})
      r.state='paused';r.error='';r.notice='הבדיקה הנוספת הופסקה לבקשתך. להמשך לחצו על התחלת תמלול.'
      await persist(r);queue()
     },'soft'))
    }
    if(r.kind!=='editor'&&r.rows.length)more.append(button('איפוס',async()=>{
     if(!confirm('לאפס את הפענוחים וההצעות של הקובץ כדי לעבד אותו מחדש?'))return
     await Drafts.remove(r.id)
     if(doc.collectionId===r.id){delete doc.draftKey;delete doc.collectionId;save()}
     Object.assign(r,{draftKey:crypto.randomUUID(),rows:[],hits:[],terms:[],state:'new',settings:null,error:'',notice:''});await persist(r);refresh()
    }))
    more.append(button('הסרה',async()=>{
     if(!confirm('להסיר את הרשומה והפענוחים מהאוסף המקומי? קובץ המקור יישאר במקומו.'))return
     await Drafts.remove(r.id)
     if(doc.collectionId===r.id){delete doc.draftKey;delete doc.collectionId;save()}
     records.delete(r.id);files.delete(r.id);await db('clips','delete',r.id).catch(warning);refresh()
    },'danger'))
    row.append(more)
   }
   if(r.notice)row.append(node('p',r.notice,'issue'))
   if(r.rows.at(-1)?.extra)row.append(node('small','הנוסח הראשון נשמר · בדיקה חוזרת בדפדפן','phase'))
   if(r.rows.at(-1)?.awaiting)row.append(node('small','הנוסח הראשון נשמר · ההשוואה טרם הושלמה','phase'))
   if(!offline&&r.state==='error')row.append(node('p','בניסיון האחרון · '+r.error,'issue'))
   if(view&&r.state==='running'){
    view.element=node('small','','phase');updateClock(view)
    row.append(view.element)
    if(view.total||r.settings.span){
     const meter=node('progress')
     meter.max=view.total||r.settings.span;meter.value=elapsed||0;meter.setAttribute('aria-label','שמע שתומלל בדגימה')
     row.append(meter)
    }
   }
   el.append(row)
  }
  $('batchStart').hidden=batchActive;$('batchStart').disabled=batchActive||!all.some(r=>pending(r)&&!missing(r))
  $('batchStop').hidden=!batchActive;$('batchStop').disabled=!batchActive
  for(const x of document.querySelectorAll('#options select,#addDrive,#addDir,#addMany,#fromEditor,#group,#cleanLab'))x.disabled=batchActive
  configure()
 }
 function refresh(){
  if(!batchActive)updateLearning()
  queue();lex()
  if(!batchActive)status([...records.values()].some(r=>pending(r)&&missing(r))?'חברו מחדש קבצים מהמחשב כדי להמשיך בתמלול שלהם.':'')
 }
 function decision(id,from,to,accept){
  if(!norm(from)||!norm(to)||from.length>100||to.length>100||from.trim().split(/\s+/).length>5)return alert('בדקו את שני הביטויים. עד חמש מילים במקור.')
  const d={id,from:from.trim(),to:to.trim(),accept}
  decisions.set(id,d);db('lexicon','put',d,id).catch(warning);sync();lex()
 }
 function lex(){
  const mode=$('lexView').value,s=norm($('lexSearch').value),host=$('lexList')
  const approved=['accepted','rejected','pending'].includes(mode)
  let list=mode==="learned"?learned.map(a=>({...a})):approved?[...decisions.values()].filter(d=>d.accept===(mode==='pending'?null:mode==='accepted')):Lexicon.rank(records.values(),mode==="words").filter(x=>!decisions.has(x.id)&&(mode!=='cross'||x.speakers.size>1))
  if(s)list=list.filter(x=>norm(x.from+' '+x.to).includes(s))
  host.replaceChildren(node('p',list.length+' ביטויים בתצוגה · '+sharedTerms.length+' במילון המאושר'))
  for(const a of page($('lMore'),list,lPage,v=>{lPage=v;lex()})){
   const row=node('div','','flex entry')
   const label=node('div',a.from===a.to?a.to+' · כתיב מועדף':a.from+' ← '+a.to,'grow')
   row.append(label)
   if(mode==='pending'){
    row.append(button('אישור',()=>decision(a.id,a.from,a.to,true),'primary'),button('דחייה',()=>decision(a.id,a.from,a.to,false)))
   }else if(approved){
    row.append(button('ביטול החלטה',()=>{decisions.delete(a.id);db('lexicon','delete',a.id).catch(warning);sync();lex()}))
   }else{
    label.append(node('small',a.n+' מופעים · '+a.files.size+' קבצים · '+a.speakers.size+' דוברים מסומנים · '+a.kind))
    const swap=button('⇄',()=>{[a.from,a.to]=[a.to,a.from];label.firstChild.nodeValue=a.from+' ← '+a.to})
    swap.title='היפוך הכיוון'
    row.append(button('הקשר ושמע',()=>inspect(a.examples)))
    if(mode!=='words')row.append(swap)
    row.append(button('עריכה',()=>{const val=prompt('נוסח רצוי למילון',a.to);if(val?.trim()){a.to=val.trim();label.firstChild.nodeValue=a.from+' ← '+a.to}}),button('אישור',()=>decision(a.id,a.from,a.to,true),'primary'),button('דחייה',()=>decision(a.id,a.from,a.to,false)))
   }
   host.append(row)
  }
 }
 $('lexSearch').oninput=$('lexView').onchange=()=>{lPage=0;lex()}
 const fileFor=async(r,signal)=>{
  if(files.has(r.id))return files.get(r.id)
  if(r.kind==='drive')return DriveInput.get(r,signal)
  throw Error('בחרו מחדש את הקובץ המקומי.')
 }
 async function openRecord(r){
  if(busy())return
  if(!r.draftKey){r.draftKey=crypto.randomUUID();await persist(r)}
  if(doc.collectionId===r.id&&doc.rows.length===r.rows.length&&r.rows.every((x,i)=>x.a===doc.rows[i].a&&x.t===doc.rows[i].t&&x.b===doc.rows[i].b&&x.passes?.length===doc.rows[i].passes?.length)){
   doc.draftKey=r.draftKey;save()
   revealEditor()
   if(!recording&&r.kind!=='editor'){
    const target=doc
    try{const f=await fileFor(r);if(doc===target&&!recording)attachRecording(f)}catch(e){if(doc===target)say(e.message)}
   }
   return
  }
  const before=doc
  const draft=doc.collectionId===r.id?doc:await Drafts.get(r)
  if(doc!==before||batchActive||!records.has(r.id)||!protect())return
  replace({speaker:draft?.speaker??r.speaker,collectionId:r.id,draftKey:r.draftKey,at:draft?.at,name:r.name,dict:doc.dict,altImported:draft?.altImported,alt:draft?.altImported?draft.alt:choiceNames[r.settings?.reviewer||r.settings?.second]||'נוסח נוסף',rows:Studio.merge(r.rows,draft)})
  revealEditor();say(draft?'הטיוטה נפתחה במקום האחרון.':'ההגהה נשמרת בנפרד לכל הקלטה בתור.')
  if(r.kind==='editor')return
  const target=doc
  try{const f=await fileFor(r);if(doc===target&&!recording)attachRecording(f)}catch(e){if(doc===target)say(e.message)}
 }
 function stopClip(){
  ++seq;$('clip').pause();$('clip').removeAttribute('src');if(listenURL)URL.revokeObjectURL(listenURL);listenURL=''
 }
 $('listen').addEventListener('close',stopClip)
 function inspect(examples){
  const host=$('listenText');host.replaceChildren();$('listen').showModal()
  for(const x of examples.slice(0,20)){
   const r=records.get(x.id),line=r.rows.find(y=>y.t===x.t)
   if(!line)continue
   const title=node('p',(x.kind?x.kind+' · ':'')+r.name+' · '+(r.speaker||'ללא שם דובר')+' · '+stamp(x.t))
   host.append(title,node('p',line.a),node('p',(x.kind==='הסכמה'||x.kind==='מחלוקת')?(line.b||line.second||''):line.ok&&line.text?line.text:line.b||line.second||''))
   if(r.kind!=='editor')host.append(button('ניגון הקטע',async()=>{
    stopClip();const token=seq
    try{
     const file=await fileFor(r);if(token!==seq)return
     const finish=line.stop||x.t+28
     const part=file.read?await AudioFlow.clip(file,x.t,finish,()=>token===seq):file
     if(token!==seq)return
     const a=$('clip');a.src=listenURL=URL.createObjectURL(part);a.currentTime=file.read?0:x.t
     a.ontimeupdate=()=>{if(!file.read&&a.currentTime>=finish)a.pause()};await a.play()
    }catch(e){alert(e.message)}
   }))
  }
 }
 const item=(id,name,kind)=>({id,name,kind,speaker:$('group').value.trim(),rows:[],hits:[],terms:[],state:'new'})
 function insert(r){
  if(records.has(r.id))return false
  records.set(r.id,r);persist(r);return true
 }
 async function local(selected){
  if(busy())return
  await ready;let count=0
  for(const f of selected){
   if(!/^audio\//.test(f.type)&&!/[.](ogg|opus|mp3|m4a|wav|flac|webm)$/i.test(f.name))continue
   const id='local:'+identify(f)+'|'+f.webkitRelativePath
   files.set(id,f);if(insert(item(id,f.name,'local')))count++
   else if(records.get(id).state==='error'){const old=records.get(id);old.state=old.rows.length?'paused':'new';old.error='';persist(old)}
  }
  refresh();status(count?'נוספו '+count+' הקלטות.':selected.some(f=>files.has('local:'+identify(f)+'|'+f.webkitRelativePath))?'הקבצים כבר בתור וחוברו מחדש.':'בחרו קובצי שמע נתמכים. להוספת תיקייה לחצו על ״תיקייה״.')
 }
 function drive(items,skipped=0){
  if(busy())return
  let count=0
  for(const x of items){
   const id='drive:'+x.id,old=records.get(id)
   if(old){
    if(x.resource&&old.resource!==x.resource){old.resource=x.resource;persist(old)}
    continue
   }
   if(insert({...item(id,x.name,'drive'),driveId:x.id,resource:x.resource||''}))count++
  }
  refresh()
  status('נוספו '+count+' הקלטות מדרייב.'+(items.length>count?' כבר באוסף · '+(items.length-count)+'.':'')+(skipped?' דילגנו על '+skipped+' פריטים שאינם הקלטות מזוהות.':'')+' קבצים יירדו רק בעת שימוש.')
 }
 for(const [a,b] of [['addMany','many'],['addDir','dirfiles']]){
  $(a).onclick=()=>{if(!busy()){$(b).value='';$(b).click()}}
  $(b).onchange=e=>local([...e.target.files])
 }
 $('fromEditor').onclick=async()=>{
  if(busy()||job)return
  if(doc.demo)return say('הדוגמה אינה משתתפת בלימוד. פתחו תמליל משלכם.')
  if(!doc.rows.some(r=>r.ok||r.b||r.second)&&!confirm('קיים נוסח יחיד. יופקו רק התאמות למילון הבסיס. להמשיך?'))return
  status('מנתח את התמליל…');await ready
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(doc.rows.map(r=>[r.t,r.a]))))
  const source=records.get(doc.collectionId)
  const id=source&&source.rows.length===doc.rows.length&&source.rows.every((x,i)=>x.t===doc.rows[i].t&&x.a===doc.rows[i].a)?source.id:'editor:'+Array.from(new Uint8Array(bytes)).join('.')
  if(records.has(id)&&!confirm('התמליל כבר באוסף. לעדכן אותו עם העריכות האחרונות?'))return
  const r=records.get(id)||item(id,String(doc.name),'editor')
  r.rows=doc.rows.map(x=>({...x}));r.hits=Lexicon.extract(r.rows);r.terms=Lexicon.terms(r.rows);if(r.kind==='editor')r.state='done'
  records.set(id,r);await persist(r);refresh();say('התמליל נוסף לאוסף. להצעות פתחו את המילון.')
 }
 function halt(){
  if(!batchActive)return
  cancelled=true
  for(const w of workers){w.abort.abort();w.reject?.(Error('העיבוד נעצר'));w.worker?.terminate()}
  status('עוצר לאחר שמירת הקטעים שהושלמו…')
 }
 $('batchStop').onclick=halt
 const worker=()=>({worker:new Worker('recognition.js?v=12'),abort:new AbortController(),batch:true})
 async function lane(todo,total){
  // One worker per model in a lane, reused across recordings.
  const pool=new Map()
  const get=m=>{if(!pool.has(m)){const w=worker();pool.set(m,w);workers.push(w)}return pool.get(m)}
  while(todo.length&&!cancelled){
   const r=todo.shift(),cfg=r.settings
   let parallel
   const personal=Learning.automatic(r.speaker)
   const dict=[...allTerms(),...personal],reader=Studio.reader(dict)
   live.set(r.id,{start:Date.now(),changed:Date.now(),text:'קורא את הקובץ'})
   r.state='running';r.error='';if(!r.rows.length)r.notice='';queue()
   try{
    for(const [m,w] of pool)if(m!==cfg.model&&m!==cfg.second&&m!==(cfg.reviewer==='zip'?'zip-review':cfg.reviewer)){w.worker.terminate();pool.delete(m)}
    let main=cfg.model,other=cfg.second,fallback=false
    const smart=cfg.smart&&main==='zip'&&other==='ctlarge'
    if(smart&&!Assist.connected()){other='';r.notice='Large מנותק · הבדיקה החוזרת פועלת באותו מנוע, Zipformer.'}
    const view=live.get(r.id)
    if(main==='zip'){get(main).beam=cfg.triple?4:1;get(main).terms=[]}
    const lang=m=>languageFor(m)||cfg.lang
    const f=await fileFor(r,get(main).abort.signal)
    view.total=cfg.span||r.seconds
    if(!r.seconds&&!f.read){
     const probe=new Audio()
     const url=URL.createObjectURL(f)
     let done=false
     const release=()=>{
      if(done)return
      done=true;URL.revokeObjectURL(url);probe.removeAttribute('src')
     }
     probe.onloadedmetadata=()=>{
      if(!done&&Number.isFinite(probe.duration)&&probe.duration>0){
       r.seconds=probe.duration;view.total=cfg.span?Math.min(cfg.span,r.seconds):r.seconds
      }
      release()
     }
     probe.onerror=release;probe.preload='metadata';probe.src=url;setTimeout(release,12000)
    }
    if(cancelled)break
    let next=r.rows.at(-1)?.stop??r.rows.length*28
    const downgrade=(broken,working,err)=>{
     if(smart&&broken==='zip')throw err
     if(cancelled||!working||lang(broken)!==lang(working))throw err
     pool.get(broken)?.worker.terminate();pool.delete(broken)
     r.notice='המשך במנוע יחיד · '+choiceNames[working]+'. '+String(err.message||err).slice(0,190)
     main=working;other=''
    }
    const run=(model,pcm,number,line)=>{
     const w=get(model)
     w.report=msg=>phase(r,msg+' · קטע '+number)
     w.report('מכין קטע · '+choiceNames[model])
     if(Assist.native(model)){
      w.report('ממתין לתוצאה במחשב · '+choiceNames[model])
      if(model==='ctzip')return Assist.accelerate(AudioFlow.wav([pcm],pcm.length),w.abort.signal).then(d=>{
       w.marks=d.marks;w.uncertain=d.signal
       return d.text
      })
      return Assist.send(model,AudioFlow.wav([pcm],pcm.length),w.abort.signal,line?.a||'')
     }
     return infer(w,pcm,model,lang(model))
    }
    // The first result is durable before the comparison worker starts. Never re-run it on resume.
    async function compare(line,pcm){
     try{
      line.b=await run(other,pcm,r.rows.length,line)
      if(other==='ctlarge')line.checkedLarge=true
      if(cancelled)return
     }catch(e){downgrade(other,main,e)}
     delete line.awaiting
     await persist(r)
    }
    async function listenAgain(line,pcm){
     const w=get('zip')
     const original=w.beam
     try{
      line.passes??=[]
      for(let k=line.passes.length;k<line.extra&&!cancelled;k++){
       w.beam=4;w.terms=Assist.terms(line.a)
       w.report=()=>phase(r,'האזנה נוספת בדפדפן · קטע '+r.rows.length+' · '+(k+2)+' מתוך '+(line.extra+1))
       w.report()
       const text=await infer(w,Studio.resample(pcm,k===0?1.06:.92),'zip','he')
       if(cancelled)return
       line.passes.push({text,label:k===0?'האזנה מהירה':'האזנה איטית'})
       if(!line.reason&&different(line))line.reason='הבדלים בין ההאזנות'
       await persist(r)
      }
      if(!cancelled){delete line.extra;await persist(r)}
     }catch(e){
      if(!cancelled){delete line.extra;r.notice='האזנה נוספת נכשלה. התמליל הראשון נשמר.';await persist(r)}
     }finally{w.beam=original;w.terms=[]}
    }
    if(cfg.parallel){
     r.notice=''
     parallel=reviewLane({r,cfg,read:reader,worker:get,save:()=>persist(r),stop:()=>cancelled,progress:msg=>phase(r,msg),profile:personal,dict})
     await parallel.resume(f,windows)
    }
    const last=r.rows.at(-1)
    if(last?.extra){
     for await(const part of windows(f,last.t,last.stop,()=>!cancelled,false)){
      await listenAgain(last,part);break
     }
     if(cancelled)break
     if(last.extra)throw Error('לא ניתן לחזור אל הקטע להשוואה.')
    }
    if(last?.awaiting&&!other&&smart){delete last.awaiting;r.notice='Large מנותק · אפשר לחזור לקטע בעורך';await persist(r)}
    if(last?.awaiting&&other){
     for await(const audio of windows(f,last.t,last.stop,()=>!cancelled,false)){
      if(cancelled)break
      await compare(last,audio)
      break
     }
     if(cancelled)break
     if(last.awaiting)throw Error('לא ניתן לקרוא שוב את הקטע להשוואה.')
    }
    for await(const pcm of windows(f,next,cfg.span||Infinity,()=>!cancelled,true)){
     if(cancelled)break
     const t=next,stop=Math.round(next*16000+pcm.length)/16000
     const completed=total-todo.length-live.size
     status('הסתיימו '+completed+' מתוך '+total+' · כעת בעיבוד '+live.size)
     const measured=performance.now()
     const copy=parallel||other||cfg.triple||smart?pcm.slice():null
     let text
     try{text=await run(main,pcm,r.rows.length+1)}
     catch(e){
      if(cancelled)break
      if(cfg.precision&&main==='zip'&&parallel){
       // The reviewer worker must be idle before its message handler can be reused.
       await parallel.finish()
       if(cancelled)break
       downgrade(main,cfg.reviewer,e)
       fallback=true
      }else downgrade(main,other,e)
      try{text=await run(main,fallback?copy.slice():copy,r.rows.length+1)}
      catch(secondError){r.notice='';throw Error('שני המנועים נכשלו. '+String(e.message).slice(0,70)+' · '+String(secondError.message).slice(0,70))}
     }
     if(cancelled)break
     const line={t,stop,a:text||'[לא פוענח]',engine:main,primaryMs:Math.round(performance.now()-measured)}
     if(cfg.precision)line.acoustic=Precision.acoustic(copy)
     if(main==='zip'||main==='ctzip'){
      const first=get(main)
      if(first.uncertain)line.signal=first.uncertain
      if(first.marks){line.marks=first.marks;if(!Studio.validMarks(line))delete line.marks}
     }
     if((main==='zip'||main==='ctzip')&&(cfg.context||cfg.smart)){
      Precision.enrich([...r.rows.slice(-1),line],r.rows.length?1:0,dict,reader)
      if(line.contextFlags?.length)line.reason=line.contextFlags[0]
     }
     if(cfg.precision){
      const score=Precision.risk(line)
      if(score.level>=25)line.reason=score.why.slice(0,3).join(' · ')
      line.reviewPriority=score.level
     }
     if(smart)line.reason=Assist.reason(line)
     if(other&&(!smart||line.reason))line.awaiting=true
     if((cfg.triple||smart&&!other&&line.reason)&&main==='zip'&&!/^\[שמע חלש/.test(line.a))line.extra=cfg.triple?2:1
     if(fallback){line.reviewState='fallback';line.reason='פענוח במנוע יחיד לאחר תקלה ב־Zipformer'}
     else if(parallel)line.reviewState='group'
     r.rows.push(line);next=stop
     await persist(r)
     if(cancelled)break
     if(parallel&&!fallback)await parallel.push(line,copy)
     if(line.extra){queue();await listenAgain(line,copy)}
     if(cancelled)break
     if(line.awaiting){
      queue()
      await compare(line,copy)
     }
     if(cancelled)break
     if(!view.begin){view.begin=Date.now();view.offset=stop}
     view.elapsed=stop
     phase(r,'קורא שמע');queue()
    }
    if(parallel&&!cancelled)await parallel.finish()
    if(!cancelled&&!r.rows.length)throw Error('לא נמצא שמע נתמך.')
    r.state=cancelled?'paused':'done'
   }catch(e){
    r.state=cancelled?'paused':'error'
    if(!cancelled)r.error=String(e.message||'תקלה בזיהוי').slice(0,180)
    for(const w of pool.values()){w.abort.abort();w.reject?.(Error('העיבוד נכשל'));w.worker.terminate()}
    pool.clear()
   }finally{
    if(parallel)await parallel.settle()
    if(r.state==='running')r.state='paused'
    r.hits=Lexicon.extract(r.rows);r.terms=Lexicon.terms(r.rows);await persist(r);live.delete(r.id);if(!batchActive)updateLearning();queue();lex()
   }
  }
 }
 $('batchStart').onclick=async()=>{
  await ready
  if(batchActive||job)return status('כבר מתבצע תמלול. עצרו אותו לפני הפעלת האוסף.')
  configure()
  const precision=$('preset').value==='precision'
  const parallelMode=precision||$('preset').value==='parallel'
  const cfg={precision,coverage:$('precisionScope').value,parallel:parallelMode,reviewer:precision?$('precisionModel').value:parallelMode?$('reviewEngine').value:'',every:+$('reviewEvery').value,adopt:precision?$('precisionAdopt').checked:$('adoptDraft').checked,context:parallelMode||['boost','context'].includes($('preset').value),triple:$('preset').value==='triple',smart:$('preset').value==='smart',model:$('primaryModel').value,second:$('otherModel').value,span:+$('span').value,lang:$('spoken').value}
  if(cfg.second===cfg.model)return status('בחרו שני מודלים שונים, או מנוע יחיד.')
  if(heavyModel(cfg.model)&&heavyModel(cfg.second))return status('כדי לחסוך בזיכרון בחרו רק מנוע גדול אחד לצד Zipformer, Base או Tiny.')
  const todo=[...records.values()].filter(r=>pending(r)&&!missing(r))
  if(!todo.length)return status('לא נותרו קבצים בתור. הוסיפו הקלטות או אפסו רשומה לעיבוד חוזר.')
  if(!Assist.connected()&&todo.some(r=>{
   const c=r.rows.length&&r.settings?r.settings:cfg
   return !c.smart&&[c.model,c.second,c.reviewer].some(Assist.native)
  }))return status('חברו תחילה את מנוע המחשב או בחרו מסלול דפדפן.')
  for(const r of todo)if(!r.rows.length||!r.settings)r.settings={...cfg}
  const n=todo.length,heavy=todo.some(r=>[r.settings.model,r.settings.second].some(heavyModel))
  const limit=Math.min(n,heavy||todo.some(r=>r.settings.parallel||r.settings.model==='ctzip')?1:+$('slots').value)
  batchActive=true;cancelled=false;workers=[];qPage=0;queue()
  const timer=setInterval(()=>live.forEach(updateClock),1000)
  status('מכין את התור לעיבוד')
  let unexpected=false
  try{unexpected=(await Promise.allSettled(Array.from({length:limit},()=>lane(todo,n)))).some(r=>r.status==='rejected')}
  finally{
   clearInterval(timer);live.clear()
   for(const w of workers)w.worker.terminate()
   workers=[];batchActive=false;refresh()
   const failed=[...records.values()].filter(r=>r.state==='error'&&!missing(r)).length
   status((unexpected?'חלק מהעיבוד נכשל. בדקו את הרשומות ונסו שנית.':cancelled?'התמלול נעצר. קטעים שהושלמו נשמרו.':failed?'התור הסתיים עם שגיאות.':'התמלול הסתיים.')+(failed?' קבצים שלא הושלמו · '+failed:'')+([...records.values()].some(r=>pending(r)&&missing(r))?' דילגנו על הקלטות שדורשות חיבור מחדש.':''))
  }
 }
 $('saveLex').onclick=()=>download('json',JSON.stringify({format:'kol-dictionary-1',terms:sharedTerms}),'kol-dictionary')
 $('loadLex').onclick=()=>{$('lexfile').value='';$('lexfile').click()}
 $('lexfile').onchange=async e=>{
  try{
   const d=JSON.parse(await e.target.files[0].text())
   if(d.format!=='kol-dictionary-1'||!Array.isArray(d.terms)||d.terms.length>2000||d.terms.some(pair=>!Array.isArray(pair)||pair.length!==2||pair.some(s=>typeof s!=='string'||!s.trim()||s.length>100)))throw Error()
   for(const [from,to] of d.terms){
    const id=norm(from)+'|'+norm(to)
    if(decisions.has(id))continue
    const rule={id,from,to,accept:d.proposed?null:true};decisions.set(id,rule);await db('lexicon','put',rule,id)
   }
   if(d.proposed){$('lexView').value='pending';$('lexSearch').value='';lPage=0}
   sync();lex();$('dictionaryMsg').textContent=d.proposed?'הצעות האימון נטענו במצב כבוי. עברו עליהן לפני הפעלה.':'המילון נטען.'
  }catch{$('dictionaryMsg').textContent='ייבוא המילון נכשל. בדקו שהקובץ הוא גיבוי מילון תקין.'}
 }
 $('cleanLab').onclick=async()=>{
  if(busy()||!confirm('למחוק את כל הפענוחים, מילוני הדוברים וההחלטות במילון המשותף בדפדפן? קובצי המקור והעורך לא יימחקו.'))return
  await Drafts.remove()
  if(doc.collectionId){delete doc.draftKey;delete doc.collectionId;save()}
  await Promise.all(['clips','lexicon'].map(n=>db(n,'clear')))
  Learning.clear();files.clear();records.clear();decisions.clear();sync();refresh()
 }
 function speakerFor(id,name){
  const r=records.get(id)
  if(!r)return
  r.speaker=name;persist(r);queue()
 }
 return {drive,halt,speakerFor}
})()
