'use strict'
const $=id=>document.getElementById(id),{parse,stamp,suggest,norm,align,seeds,sources}=Engine
let sharedTerms=[],batchActive=false,opusLoad
let inferred=new Map()
const allSuggestions=text=>Lexicon.supplement(text,suggest(text,allTerms()),inferred)
const allTerms=()=>[...doc.dict,...sharedTerms]
const storeKey='kol-hahitvaadut:v1',audio=$('audio'),edit=$('edit')
const demo=()=>({name:'דוגמה לתרגול הגהה',demo:true,dict:[],rows:[
 {t:0,a:'אחרי התפילה למדנו מאמרי חסידס לקראת ההתוועדות.',b:'אחרי התפילה למדנו מאמרי חסידות לקראת ההתוועדות.'},
 {t:12,a:'המשפיע פתח את הספר ליקוטי סיכס והצביע על השורה הראשונה.',b:'המשפיע פתח את הספר לקוטי שיחות והצביע על השורה הראשונה.'},
 {t:26,a:'ביידיש אמרו דוס הייסט, וכאן עצרו להסביר.',b:'ביידיש אמרו דאָס הייסט, וכאן עצרו להסביר.'},
 {t:39,a:'[לא ברור]'},
 {t:54,a:'קובעים זמן בכל יום ללימוד פנימיוס התוירה.'},
 {t:69,a:'בשבוע הבא ניפגש שוב ונמשיך ללמוד.'}
],alt:'דוגמה ב׳'})
let job=null,recording=null,sourceLines=[],index=0,visible=[],hits=[],lastUrl='',cached=null
const say=s=>$('info').textContent=s
function checked(data){
 if(!data||!Array.isArray(data.rows)||!data.rows.length||data.rows.length>30000||!Array.isArray(data.dict)||data.dict.length>500||data.dict.some(v=>!Array.isArray(v)||v.length!==2||v.some(s=>typeof s!=='string'||s.length>80))||data.rows.some((r,i)=>!r||!Number.isFinite(r.t)||r.t<0||r.t>3599999||i&&r.t<data.rows[i-1].t||typeof r.a!=='string'||(r.advice!=null&&(!Array.isArray(r.advice)||r.advice.length>10||r.advice.some(x=>typeof x?.text!=='string'||typeof x.by!=='string'||x.text.length>4000)))||r.reason!=null&&typeof r.reason!=='string'||['b','text','second'].some(k=>r[k]!=null&&typeof r[k]!=='string')))throw Error('קובץ הפרויקט אינו תקין.')
 for(const r of data.rows){
  if(typeof r.machineDraft!=='string')delete r.machineDraft
  if(typeof r.reading!=='string')delete r.reading
  if(r.marks!=null&&!Studio.validMarks(r))delete r.marks
  if(r.passes!=null&&(!Array.isArray(r.passes)||r.passes.length>2||r.passes.some(x=>typeof x?.text!=='string'||typeof x.label!=='string')))throw Error('חלופות לא תקינות')
  if(r.history!=null&&(!Array.isArray(r.history)||r.history.length>8||r.history.some(x=>typeof x?.s!=='string')))delete r.history
 }
 return data
}
let doc=demo()
try{const saved=localStorage.getItem(storeKey);if(saved)doc=checked(JSON.parse(saved))}catch{say('השמירה בדפדפן אינה זמינה. יש לייצא גיבוי.')}
index=Number.isInteger(doc.at)&&doc.rows[doc.at]?doc.at:0
function revealEditor(scroll=true){
 $('editor').hidden=false;$('goEditor').hidden=false
 if(scroll)$('editor').scrollIntoView({block:'start'})
 draw()
}
function save(){
 doc.at=index;Drafts.schedule(doc)
 try{localStorage.setItem(storeKey,JSON.stringify(doc));$('status').textContent=Drafts.failed()?'ייצאו גיבוי · שמירת טיוטות אינה זמינה':'נשמר בדפדפן הזה'}catch{$('status').textContent='אין מקום לשמירה · ייצאו גיבוי עכשיו'}
}
function node(tag,content,cls){
 const el=document.createElement(tag);el.textContent=content||'';if(cls)el.className=cls;return el
}
function button(label,action,cls){let el=node('button',label,cls);el.type='button';el.onclick=action;return el}
const current=()=>doc.rows[index],body=r=>r.text??r.a,gap=r=>/לא ברור|לא פוענח|שמע חלש|חזרה חשודה|אין תמלול|פענוח חלקי|◇/.test(body(r)),different=r=>[r.reading,r.b,r.second,...(r.passes||[]).map(x=>x.text)].some(v=>v!=null&&norm(v)!==norm(r.a))
function describe(r){return r.flag?'לחזרה':r.ok?'אושר':r.recoveryCandidate?'חזרה חשודה':r.parallelReading&&r.parallelReading===r.text?'נוסח מקביל לבדיקה':r.machineDraft&&r.text===r.machineDraft?'טיוטה מבדיקה':r.reading&&r.text===r.reading?'תיקון אוטומטי':r.advice?.length?'הצעה לבדיקה':r.reason?'לבדיקה':gap(r)?'לבדיקה':different(r)?'שוני בנוסח':r.text!=null?'נערך':'טיוטה'}
function list(){
 const f=$('filter').value,q=norm($('search').value),host=$('list')
 visible=[];let ok=0
 host.replaceChildren()
 for(const [i,r] of doc.rows.entries()){
  if(r.ok)ok++
  if(q&&!norm([body(r),r.a,r.b||'',r.second||''].join(' ')).includes(q))continue
  if(f==='urgent'&&(r.ok||!(r.recoveryCandidate||r.reviewPriority>=50||r.reviewState==='fallback'||r.b&&Number.isFinite(r.agreement)&&r.agreement<.6||gap(r))))continue
  if(f==='flag'&&!r.flag||f==='assisted'&&!r.advice?.length||f==='review'&&(r.ok||!Assist.reason(r))||f==='todo'&&r.ok||f==='ok'&&!r.ok||f==='gap'&&!gap(r)||f==='diff'&&!different(r)||f==='ideas'&&!allSuggestions(body(r)).length)continue
  const btn=button('',()=>select(i,true),'item'+(index===i?' selected':''))
  visible.push(i);btn.id='row'+i
  btn.append(node('time',stamp(r.t)),node('strong',describe(r),r.ok?'done':''),node('p',body(r).slice(0,170)))
  host.append(btn)
 }
 if(!visible.length)host.append(node('p','אין קטעים שמתאימים לסינון'))
 $('approval').max=doc.rows.length;$('approval').value=ok
 $('counter').textContent=ok+' מתוך '+doc.rows.length+' אושרו'
}
function variant(label,s,original){
 const btn=button('',()=>{edit.value=s;change()},'version')
 btn.append(node('b',label))
 const known=new Set(original.split(/\s+/).map(norm))
 for(const w of s.split(/(\s+)/))btn.append(!known.has(norm(w))&&w.trim()?node('mark',w):document.createTextNode(w))
 $('variants').append(btn)
}
function proposals(){
 const r=current(),host=$('ideas'),h=$('hits');host.replaceChildren();h.replaceChildren()
 hits=allSuggestions(body(r))
 for(const a of hits)host.append(button((a.learned?'מהאוסף · ':'')+a.from+' ← '+a.to,()=>{
  edit.setRangeText(a.to,a.start,a.start+a.from.length,'select');change();edit.focus()
 }))
 if(!hits.length)host.textContent='לא נמצאו הצעות. אפשר להוסיף ביטוי במילון.'
 if(sourceLines.length)for(const [raw] of sources(body(r),sourceLines))h.append(node('p',raw))
 if(!h.childElementCount)h.textContent=sourceLines.length?'לא נמצא רצף תואם של שלוש מילים.':'אפשר לחפש ביטויים בתוך מקורות מהמחשב. ההתאמות משמשות לעיון בלבד.'
 $('state').textContent=describe(r);$('state').className=r.ok?'ok':''
 $('approve').textContent=r.ok?'ביטול אישור':'אישור והמשך ✓'
}
function render(){
 const r=current();$('title').textContent=doc.name
 $('where').textContent='קטע '+(index+1)+'  ·  '+stamp(r.t)
 $('variants').replaceChildren()
 if(r.recoveryCandidate){
  const callout=node('div','','flex recovery')
  callout.append(node('b','חזרה חריגה בטיוטה הראשונה. כדאי להתחיל בהשוואה לנוסח Large.'),
   button('שמיעת הקטע',()=>recording?$('hear').click():choose(),'soft'))
  $('variants').append(callout)
 }
 variant(doc.demo?'דוגמה א׳':Object.hasOwn(choiceNames,r.engine)?choiceNames[r.engine]:'תמליל מקור',r.a,r.b||r.second||r.a)
 if(r.machineDraft&&r.machineDraft!==r.b)variant('טיוטה מהבדיקה הממוקדת',r.machineDraft,r.a)
 if(typeof r.parallelReading==='string'&&r.parallelReading)variant('הצעה מנוסח מקביל · לבדיקה',r.parallelReading,r.a)
 if(r.reading)variant('מילון לפי הקשר · לבדיקה',r.reading,r.a)
 for(const pass of r.passes||[])variant(pass.label,pass.text,r.a)
 if(r.b!=null)variant(!doc.altImported&&Object.hasOwn(choiceNames,r.reviewer)?choiceNames[r.reviewer]:doc.alt||'נוסח נוסף',r.b||'[אין קטע מקביל]',r.a)
 if(Number.isFinite(r.agreement)&&!r.reviewSummary)$('variants').append(node('small','דמיון מילולי בין המנועים '+Math.round(100*r.agreement)+'% · אינו מדד דיוק'))
 if(typeof r.reviewSummary==='string')$('variants').append(node('small',r.reviewSummary+(Number.isFinite(r.agreement)?' · דמיון מילולי '+Math.round(r.agreement*100)+'% (אינו מדד דיוק)':'')))
 if(Array.isArray(r.contextReasons)&&r.contextReasons.length)$('variants').append(node('small',r.contextReasons.join(' · ')))
 if(r.reason&&r.reason!==r.reviewSummary)$('variants').append(node('small','סיבת הבדיקה · '+r.reason))
 if(Array.isArray(r.advice))for(const x of r.advice)variant(x.by+' · הצעה',x.text,r.a)
 if(r.second)variant('בדיקה מקומית נוספת',r.second,r.a)
 edit.value=body(r);proposals();list();window.FocusDesk?.render()
 if(window.FocusDesk){Learning.matches();$('speakerEdit').textContent=Learning.speaker()||'שיוך דובר'}
 const row=$('row'+index)
 if(row){const l=$('list');l.scrollTop+=row.getBoundingClientRect().top-l.getBoundingClientRect().top-l.clientHeight/3}
 $('prev').disabled=!visible.some(i=>i<index);$('next').disabled=!visible.some(i=>i>index)
}
function select(i,scroll=false){
 if(!doc.rows[i])return
 audio.pause();clipRequest++;limit=null;loopFrom=null;index=i
 if(recording?.read){audio.removeAttribute('src');audio.load()}else if(recording&&isFinite(audio.duration))audio.currentTime=Math.min(current().t,audio.duration)
 render();save()
 if(scroll&&innerWidth<781)$('writing').scrollIntoView()
}
function change(){
 const r=current();window.FocusDesk?.remember(r);r.text=edit.value;r.ok=false;proposals();save();window.FocusDesk?.typing()
 const item=$('row'+index)
 if(item){item.querySelector('p').textContent=r.text.slice(0,170);let b=item.querySelector('strong');b.textContent=describe(r);b.className=''}
 const ok=doc.rows.filter(x=>x.ok).length;$('approval').value=ok;$('counter').textContent=ok+' מתוך '+doc.rows.length+' אושרו'
}
edit.oninput=change
$('prev').onclick=()=>select(visible.findLast(i=>i<index))
$('next').onclick=()=>select(visible.find(i=>i>index))
$('reset').onclick=()=>{if(confirm('לחזור לנוסח המקורי של הקטע הנוכחי?')){window.FocusDesk?.remember(current(),true);delete current().text;current().ok=false;save();render()}}
$('approve').onclick=()=>{
 if(!edit.value.trim())return say('הקטע ריק. אפשר לציין [לא ברור].')
 let r=current();r.ok=!r.ok;if(r.ok)delete r.flag
 Learning.learn(r)
 if(r.ok){let next=visible.find(i=>i>index&&!doc.rows[i].ok)??visible.find(i=>!doc.rows[i].ok);if(next!=null)return select(next)}
 render();save()
}
function filter(){
 list();if(visible.length&&!visible.includes(index))select(visible[0]);else render()
}
$('filter').onchange=filter
let debounce
$('search').oninput=()=>{clearTimeout(debounce);debounce=setTimeout(filter,180)}
function resetFilter(){ $('filter').value='all';$('search').value='' }
function replace(d,detach=true){
 if(detach&&recording){audio.pause();audio.removeAttribute('src');audio.load();URL.revokeObjectURL(lastUrl);recording=null;cached=null;$('audioName').textContent='לא נבחרה הקלטה';controls(false);draw()}
 Drafts.flush();doc=d;index=Number.isInteger(d.at)&&d.rows[d.at]?d.at:0;sourceLines=[];resetFilter();render();save()
}
function protect(){return !job&&(!Drafts.failed()&&doc.collectionId&&doc.draftKey||doc.demo&&!doc.rows.some(r=>r.ok||r.text!=null)||confirm('החלפת העבודה הפעילה תסיר אותה מהשמירה בדפדפן. להמשיך לאחר שגיביתם אותה?'))}
function show(id){
 if(id==='dictionary'){pairs();$('dictionaryMsg').textContent=''}
 if(id==='recognize'&&$('help').open)$('help').close()
 if(id==='recognize'){
  $('chosen').textContent=recording?recording.name:'טרם נבחר קובץ'
  if(doc.pending?.model&&!job){$('model').value=doc.pending.model;$('language').value=doc.pending.language;lockLanguage()}
  $('resume').disabled=!recording||!doc.pending
  $('recheck').disabled=!recording||doc.demo
 }
 $(id).showModal()
}
for(const d of document.querySelectorAll('dialog')){
 const close=button('×',()=>d.close(),'close')
 close.setAttribute('aria-label','סגירה')
 d.prepend(close)
 const h=d.querySelector('h2')
 if(h){h.id||=d.id+'Heading';d.setAttribute('aria-labelledby',h.id)}
}
for(const id of ['personal','shared'])$(id+'Tab').onclick=()=>{
 for(const t of ['personal','shared']){$(t).hidden=t!==id;$(t+'Tab').setAttribute('aria-pressed',String(t===id))}
}
for(const b of document.querySelectorAll('[data-show]'))b.onclick=()=>show(b.dataset.show)
$('clear').onclick=async()=>{if(!job&&!batchActive&&confirm('למחוק את העבודה, הטיוטה הפעילה והמילון האישי מהדפדפן? הפענוחים שבתור וקובצי הגיבוי במחשב יישארו.')){
 if(doc.collectionId)try{await Drafts.remove(doc.collectionId)}catch{return alert('מחיקת הטיוטה נכשלה.')}
 replace(demo());localStorage.removeItem(storeKey);$('help').close();location.reload()}}
$('demo').onclick=()=>{if(protect()){replace(demo());$('open').close();revealEditor();say('דוגמה מלאכותית לתרגול. אין הקלטה מצורפת.')}}
function read(kind){
 if(job)return say('עצרו את התמלול לפני החלפת קבצים.')
 let el=$('textfile');el.value=''
 el.onchange=async()=>{
  const file=el.files[0];if(!file)return
  try{
   if(file.size>(kind==='load'&&file.name.endsWith('.json')?48e6:8e6))throw Error('עד 48 מ״ב לגיבוי פרויקט ועד 8 מ״ב לקובץ טקסט.')
   let s=await file.text()
   if(kind==='sources'){
    sourceLines=s.split(/\r?\n/).filter(Boolean).map(l=>[l,' '+l.split(/\s+/).map(norm).filter(Boolean).join(' ')+' ']);proposals();say('נטענו '+sourceLines.length+' שורות לחיפוש.');return
   }
   if(kind==='compare'){
    const other=parse(s)
    if(doc.alt&&!confirm('להחליף את נוסח ההשוואה הקיים?'))return
    const v=align(doc.rows,other);doc.rows.forEach((r,i)=>r.b=v[i]);doc.alt=file.name;doc.altImported=true
    save();render();say('ההשוואה מבוססת על זמני תחילת הקטעים. בדקו שהגרסאות מסונכרנות.');return
   }
   let d=file.name.endsWith('.json')?checked(JSON.parse(s)):{name:file.name,rows:parse(s),dict:doc.dict}
   delete d.collectionId;delete d.draftKey;if(protect()){replace(checked(d));$('open').close();revealEditor();say('הטקסט נטען. אפשר לחבר את ההקלטה המתאימה.')}
  }catch(e){alert('לא ניתן לפתוח את הקובץ. '+e.message)}
 };el.click()
}
$('load').onclick=()=>read('load');$('source').onclick=()=>read('sources');$('compare').onclick=()=>read('compare')
function pairs(){
 const host=$('pairs');host.replaceChildren()
 for(let [i,[a,b]] of [...doc.dict,...seeds].entries()){
  const row=node('div','','flex');row.append(node('span',a+' ← '+b,'grow'))
  if(i<doc.dict.length)row.append(button('הסרה',()=>{doc.dict.splice(i,1);pairs();proposals();save();window.FocusDesk?.typing()}))
  host.append(row)
 }
}
$('pair').onsubmit=e=>{
 e.preventDefault();let a=$('from').value.trim(),b=$('to').value.trim()
 if(!a||!b||a===b||doc.dict.length>=500||a.split(/\s+/).length>5)return alert('נדרש זוג שונה של ביטויים. עד חמש מילים במקור ועד 500 רשומות.')
 doc.dict=doc.dict.filter(([k])=>k!==a);doc.dict.unshift([a,b]);e.target.reset();pairs();proposals();save();window.FocusDesk?.typing()
}
function download(ext,data,base='kol'){
 const a=document.createElement('a'),url=URL.createObjectURL(new Blob([ext==='json'?'':'\ufeff',data],{type:'text/plain;charset=utf-8'}))
 a.download=base+'-'+new Date().toISOString().slice(0,10)+'.'+ext;a.href=url;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000)
}
function end(i){return doc.rows[i+1]?.t===doc.rows[i].t?doc.rows[i].t+1:doc.rows[i+1]?.t??(Number.isFinite(doc.rows[i]?.stop)&&doc.rows[i].stop>doc.rows[i].t?doc.rows[i].stop:null)??(Number.isFinite(audio.duration)&&audio.duration>doc.rows[i].t?audio.duration:doc.rows[i].t+28)}
$('project').onclick=()=>download('json',JSON.stringify(doc,(k,v)=>['collectionId','draftKey'].includes(k)?undefined:v))
$('txt').onclick=()=>download('txt',doc.rows.map(r=>'['+stamp(r.t)+'] '+body(r)).join('\n\n'))
const srtStamp=t=>stamp(Math.round(t*1000)/1000)+','+String(Math.round(t*1000)%1000).padStart(3,'0')
$('srt').onclick=()=>download('srt',doc.rows.map((r,i)=>(i+1)+'\n'+srtStamp(r.t)+' --> '+srtStamp(end(i))+'\n'+body(r).replace(/\n+/g,' ')).join('\n\n'))

// Playback is independent of inference. No audio is sent to a remote recognizer.
let limit=null,clipRequest=0,loopFrom=null
function controls(on){for(const id of ['play','slider','back','hear'])$(id).disabled=!on}
function draw(){
 if($('editor').hidden)return
 let el=$('wave'),ctx=el.getContext('2d'),w=el.width=Math.floor(el.clientWidth*2),h=el.height=94
 let portion=audio.currentTime/(audio.duration||Infinity)
 ctx.fillStyle='#706da6';ctx.fillRect(0,45,w,4);ctx.fillStyle='#c4ceff'
 ctx.fillRect(0,45,w*portion,4);ctx.fillRect(w*portion,0,3,h)
 if(!recording?.read&&doc&&!doc.demo&&Number.isFinite(audio.duration))for(const r of doc.rows){
  const x=w*r.t/audio.duration
  ctx.fillStyle=r.ok?'#8fe8bb':'#8d93c6';ctx.fillRect(x,34,2,26)
 }
}
function tick(){
 $('slider').value=audio.currentTime
 $('clock').textContent=stamp(audio.currentTime)+(isFinite(audio.duration)?' / '+stamp(audio.duration):'')
 draw()
 if(limit!=null&&audio.currentTime>=limit){
  if($('loop').checked&&!audio.paused)audio.currentTime=recording?.read?0:loopFrom??current().t
  else{audio.pause();limit=null}
 }
}
audio.ontimeupdate=tick;audio.onplay=()=>$('play').textContent='Ⅱ';audio.onpause=()=>$('play').textContent='▶'
audio.onloadedmetadata=()=>{
 if(recording?.read){controls(true);$('slider').disabled=true;tick();return}
 $('slider').max=audio.duration;controls(true);tick()
 if(!doc.demo&&doc.rows.at(-1).t>audio.duration)say('הקלטה קצרה מהתמליל. בדקו את בחירת הקובץ.')
}
audio.onerror=()=>{if(audio.hasAttribute('src'))say('לא ניתן לנגן את הקובץ בדפדפן זה.')}
async function remotePlay(from=current().t,to=end(index)){
 const version=++clipRequest,f=recording,i=index
 say('מכין את קטע השמע מדרייב…')
 try{
  const active=()=>recording===f&&clipRequest===version&&index===i
  const clip=await AudioFlow.clip(f,from,to,active)
  if(!active())return
  if(lastUrl)URL.revokeObjectURL(lastUrl)
  audio.src=lastUrl=URL.createObjectURL(clip);audio.playbackRate=parseFloat($('speed').value)
  limit=clip.size/32000-44/32000
  await play();say('ניגון הקטע הנבחר מדרייב · '+stamp(from))
 }catch(e){if(version===clipRequest)say(e.message)}
}
async function play(){try{await audio.play()}catch{say('לא ניתן לנגן. בדקו את הקובץ.')}}
$('play').onclick=()=>{if(recording?.read&&!audio.hasAttribute('src'))return remotePlay();limit=null;audio.paused?play():audio.pause()}
$('back').onclick=()=>audio.currentTime=Math.max(0,audio.currentTime-5)
$('slider').oninput=e=>{limit=null;audio.currentTime=+e.target.value}
$('speed').onchange=e=>audio.playbackRate=parseFloat(e.target.value)
$('hear').onclick=()=>{loopFrom=null;if(recording?.read)return remotePlay();if(current().t>=audio.duration)return say('הקטע מחוץ להקלטה.');audio.currentTime=current().t;limit=end(index);play()}
function choose(){if(!job){$('file').value='';$('file').click()}else say('עצרו את התמלול לפני החלפת ההקלטה.')}
$('pick').onclick=$('connect').onclick=choose
$('file').onchange=e=>{
 attachRecording(e.target.files[0])
}
function attachRecording(f){
 if(!f)return
 cached=null;limit=null;loopFrom=null;clipRequest++;recording=f;window.FocusDesk?.render()
 if(lastUrl)URL.revokeObjectURL(lastUrl)
 if(f.read){lastUrl='';audio.removeAttribute('src');audio.load();controls(true);$('slider').disabled=true}
 else{audio.src=lastUrl=URL.createObjectURL(f);audio.playbackRate=parseFloat($('speed').value)}
 $('chosen').textContent=$('audioName').textContent=f.name
 $('resume').disabled=!doc.pending;$('recheck').disabled=doc.demo
 say(f.read?'קובץ גדול מדרייב · ניגון לפי הקטע הנבחר, עד 90 שניות.':doc.demo?'הטקסט המוצג הוא דוגמה. בחרו תמלול חדש לעיבוד ההקלטה.':'הקלטה מחוברת. לחצו על שמיעת הקטע.')
}
document.addEventListener('keydown',e=>{
 if($('editor').hidden||document.querySelector('dialog[open]'))return
 if(e.altKey&&e.code==='Space'){e.preventDefault();$('play').click()}
 if(e.ctrlKey&&e.key==='Enter'){e.preventDefault();$('approve').click()}
})
window.addEventListener('resize',draw)

async function* samples(f,active,independent=false){
 const prefix=new TextDecoder().decode(await f.slice(0,128).arrayBuffer())
 if(prefix.startsWith('OggS')&&prefix.includes('OpusHead')){
  if(!window['ogg-opus-decoder'])await (opusLoad??=new Promise((resolve,reject)=>{
   const script=document.createElement('script')
   script.src='https://cdn.jsdelivr.net/npm/ogg-opus-decoder@1.7.3/dist/ogg-opus-decoder.min.js'
   script.charset='utf-8';script.onload=resolve;script.onerror=()=>reject(Error('לא ניתן להוריד את מפענח Opus.'));document.head.append(script)
  }).catch(e=>{opusLoad=null;throw e}))
  const decoder=new window['ogg-opus-decoder'].OggOpusDecoder({sampleRate:16000})
  try{
   await decoder.ready
   for(let i=0;i<f.size&&active();i+=131072){
    const part=await decoder.decode(new Uint8Array(await f.slice(i,i+131072).arrayBuffer()))
    if(part.samplesDecoded)yield mono(part)
   }
   if(active()){const part=await decoder.flush();if(part.samplesDecoded)yield mono(part)}
  }finally{decoder.free()}
 }else{
  if(f.size>AudioFlow.small)throw Error('הקידוד אינו נתמך בקריאה הדרגתית בדפדפן זה.')
  let buffer=independent?null:cached
  if(!buffer){
   const ac=new OfflineAudioContext(1,1,16000)
   let raw=await ac.decodeAudioData(await f.arrayBuffer())
   buffer=mono({channelData:Array.from({length:raw.numberOfChannels},(_,i)=>raw.getChannelData(i)),sampleRate:raw.sampleRate})
  }
  if(!independent)cached=buffer
  yield buffer
 }
}
function mono({channelData:c,sampleRate}){
 if(sampleRate!==16000)throw Error('קצב הדגימה אינו נתמך.')
 if(c.length===1)return c[0]
 const a=new Float32Array(c[0].length)
 for(const channel of c)for(let i=0;i<a.length;i++)a[i]+=channel[i]/c.length
 return a
}
const windows=AudioFlow.windows
const heavyModel=m=>['ivrit','yit','ctfast','ctlarge','ctyi','ctyifull'].includes(m)
const languageFor=m=>['ctzip','ctlarge','ctfast','zip','ivrit'].includes(m)?'he':['ctyi','ctyifull','yit'].includes(m)?'yi':null
const choiceNames={ctzip:'Zipformer · מחשב',ctlarge:'Large · עברית',ctfast:'Turbo · מחשב',ctyifull:'Large · יידיש',ctyi:'Turbo · יידיש',ivrit:'ivrit.ai',zip:'Zipformer',yit:'יידיש Turbo',base:'Base',tiny:'Tiny'}
const downloadSize={ctzip:'73 מ״ב',ctlarge:'3.1 ג״ב',ctfast:'1.6 ג״ב',ctyifull:'3.1 ג״ב',ctyi:'1.6 ג״ב',ivrit:'1.1 ג״ב',zip:'73 מ״ב',yit:'760 מ״ב',base:'80 מ״ב',tiny:'42 מ״ב'}
const modelSize=m=>choiceNames[m]+' · כ־'+downloadSize[m]
function lockLanguage(){
 const lang=languageFor($('model').value)
 if(lang)$('language').value=lang
 $('language').disabled=!!lang
 const m=$('model').value
 $('singleNote').textContent='הורדה ראשונית · '+modelSize(m)+(heavyModel(m)?'. נדרשים כמה ג״ב פנויים בזיכרון.':'')
}
$('model').onchange=lockLanguage
lockLanguage()
function identify(f){return [f.name,f.size,f.lastModified].join('|')}
function stop(){
 if(!job)return
 job.cancel=true;job.reject?.(Error('נעצר'));job.worker.terminate();$('stop').disabled=true
}
$('stop').onclick=stop
function infer(j,pcm,model,language,retried=false){
 return new Promise((resolve,reject)=>{
  j.reject=reject
  j.worker.onmessage=({data:d})=>{
   if(d.retry){
    if(retried||j.cancel||j.abort?.signal.aborted||!d.pcm?.length)return reject(Error('ההפעלה מחדש נעצרה.'))
    j.worker.terminate()
    try{
     j.worker=new Worker(window.bundledWorker||'recognition.js?v=12')
     resolve(infer(j,d.pcm,model,language,true))
    }catch(e){reject(e)}
    return
   }
   if('progress' in d||d.stage){
    const phase=d.stage==='repair'?'מוריד מחדש רכיב פגום':d.stage==='decode'?'מתמלל':d.stage==='load'||d.progress>=100?'מכין את המנוע':'טוען רכיב של המנוע · '+d.progress+'%'
    const msg=phase+' · '+choiceNames[model]
    if(j.batch)j.report?.(msg)
    else say(msg)
    return
   }
   if(model==='zip')j.marks=d.marks
   if(model==='zip')j.uncertain=d.count?{weak:d.weak,count:d.count}:null
   if(d.error)reject(Error(choiceNames[model]+' · '+d.error));else resolve(d.text)
  }
  j.worker.onerror=()=>reject(Error(choiceNames[model]+' · לא ניתן לטעון את מנוע הדפדפן.'))
  j.worker.postMessage({pcm,model,language,retried,beam:j.beam||1,hints:j.terms||[]},[pcm.buffer])
 })
}
async function recognize(mode){
 if(job||batchActive)return alert('התמלול כבר פועל. אפשר לעצור אותו בסרגל הנגן.')
 if(!recording)return alert('בחרו הקלטה תחילה.')
 if(location.protocol==='file:' && !window.bundledWorker)return alert('לתמלול מקומי יש לפתוח את גרסת האתר ב־GitHub Pages.')
 const f=recording,one=mode==='recheck',trial=mode==='trial',resume=mode==='resume'
 const model=$('model').value,language=$('language').value
 if(resume&&(doc.pending?.id!==identify(f)||doc.pending.model!==model||doc.pending.language!==language))return alert('להמשך דרושים הקובץ, המודל והשפה המקוריים.')
 if(!one&&!resume&&!trial&&!protect())return
 if(one&&current().second&&!confirm('להחליף את הפענוח הנוסף של הקטע?'))return
 
 const at=index,r=current()
 let t=one?r.t:resume?doc.pending.next:0,until=one?end(at):trial?28:Infinity
 $('recognize').close();revealEditor()
 const j=job={worker:new Worker(window.bundledWorker||'recognition.js?v=12'),cancel:false}
 $('running').hidden=false;$('stop').disabled=false;$('progress').value=0
 let begun=resume,any=false,alternatives=[]
 try{
  say('הכנת שמע מקומי וטעינת המנוע…')
  for await(const pcm of windows(f,t,until,()=>!j.cancel,!one&&!trial)){
   if(j.cancel)break
   const length=pcm.length/16000
   say('בתמלול · '+stamp(t)+' · '+model)
   const text=(await infer(j,pcm,model,language))||'[לא פוענח]'
   any=true
   if(trial){say('בדיקת פתיחה · '+text);return}
   if(one){alternatives.push(text);t+=length;continue}
   const line={t,engine:model,marks:j.marks,signal:j.uncertain,a:text,stop:Math.round((t+length)*16000)/16000}
   if(!begun){replace({name:f.name,rows:[line],dict:doc.dict},false);begun=true}
   else doc.rows.push(line)
   t=line.stop
   doc.pending={id:identify(f),next:t,model,language}
   $('progress').value=Math.min(1,t/(audio.duration||Infinity))
   save();list();draw()
  }
  if(j.cancel)return
  if(!any&&!resume)throw Error('לא נמצא שמע בטווח שנבחר.')
  if(one){r.second=alternatives.join(' ');r.ok=false;index=at}
  else delete doc.pending
  say(one?'נוסף פענוח נפרד להשוואה.':'התמלול הסתיים. מומלץ לייצא גיבוי ולהתחיל בהגהה.')
 }catch(e){if(!j.cancel)say('התמלול הופסק. בדקו את החיבור בעת הורדת המודל ואת סוג הקובץ. '+e.message)}
 finally{
  if(j.cancel)say('הפעולה נעצרה. קטעים שהושלמו נשמרו בעבודה הפעילה.')
  j.worker.terminate();job=null;$('running').hidden=true;render();save()
 }
}
for(const id of ['start','trial','resume','recheck'])$(id).onclick=()=>recognize(id)
controls(false);render();draw()
if(!doc.demo||doc.rows.some(r=>r.text!=null||r.ok))revealEditor(false)
if(doc.demo)say('דוגמה לתרגול · אין הקלטה מצורפת')
// Keep the interface usable on networks that block the optional typeface.
async function typeface(){
 try{
  const res=await fetch('https://cdn.jsdelivr.net/npm/@fontsource-variable/heebo@5.2.6/files/heebo-hebrew-wght-normal.woff2',{credentials:'omit',referrerPolicy:'no-referrer'})
  if(!res.ok)return
  const face=await new FontFace('Heebo',await res.arrayBuffer(),{weight:'100 900'}).load()
  document.fonts.add(face)
 }catch{}
}
typeface()
