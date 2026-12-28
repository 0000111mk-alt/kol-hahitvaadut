'use strict'
const Assist=(()=>{
 const native=m=>['ctzip','ctfast','ctlarge','ctyi','ctyifull'].includes(m)
 const vendors={gpt:'OpenAI',scribe:'ElevenLabs',groq:'Groq',groqfull:'Groq'}
 const dictionaries=[
  ['hermitdave/FrequencyWords/master/content/2018/he/he_50k.txt','0069e931eb1ca0aaf638ea806b0d9d5810d787c51ada944da564a2fb213af41d'],
  ['alephreish/hunspell-yi/master/yi.dic','7c122babdcb20c47a87459ab3192c4c2f35900420b84bca35960a1a48de82ee0']]
 let words=new Set(),code='',provider='',task=null,preview=null
 const brief=s=>$('wordStatus').textContent=s
 function add(text){
  for(const line of text.split(/\r?\n/)){
   const w=norm(line.trim().replace(/װ/g,'וו').replace(/ױ/g,'וי').replace(/ײ/g,'יי').split(/[\s/]/)[0])
   if(/^[א-ת]{2,40}$/.test(w)&&words.size<300000)words.add(w)
  }
  brief(words.size.toLocaleString('he')+' צורות כתיב ייחודיות נטענו ללשונית')
 }
 $('addWords').onclick=()=>$('wordFile').click()
 $('wordFile').onchange=async e=>{
  const f=e.target.files[0];if(!f)return
  e.target.value=''
  if(f.size>6000000)return brief('עד 6 מ״ב לרשימה.')
  try{add(await f.text())}catch{brief('קריאת הרשימה נכשלה.')}
 }
 $('forgetWords').onclick=()=>{words.clear();brief('הרשימות נוקו. המילון האישי נשמר.')}
 $('loadWords').onclick=async()=>{
  $('loadWords').disabled=true;brief('מוריד מילונים…')
  let failed=0
  for(const [path,hash] of dictionaries)try{
   const res=await fetch('https://raw.githubusercontent.com/'+path,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45000)})
   const data=await res.arrayBuffer()
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('')
   if(!res.ok||digest!==hash)throw Error()
   add(new TextDecoder().decode(data))
  }catch{failed++}
  if(failed)brief('נטענו '+words.size+' צורות כתיב. לא ניתן לאמת או להוריד '+failed+' רשימות. אפשר לייבא מהמחשב.')
  $('loadWords').disabled=false
 }
 function reason(r){
  if(r.flag)return 'סומן ידנית לחזרה'
  if(r.ok)return ''
  if(r.reason)return r.reason
  const s=body(r).trim()
  if(!s||gap(r))return 'חסר או שמע חלש'
  if(Studio.domainRisk(s))return 'מונח חסידי או תאריך לבדיקה'
  if(different(r))return 'הבדלים בין נוסחים'
  const hits=allSuggestions(s)
  if(hits.length)return 'התאמה למילון · '+hits.slice(0,2).map(h=>h.from+' ← '+h.to).join(' · ')
  if(r.signal?.weak>=3&&r.signal.weak/r.signal.count>=.12)return 'התלבטות בין חלופות בזיהוי הקולי'
  const tokens=s.split(/\s+/).map(norm).filter(Boolean)
  if(r.stop-r.t>=12&&tokens.length<4)return 'מעט מילים ביחס למשך'
  if(/(.{4,40}?)\1{2,}/u.test(s))return 'חזרה חשודה'
  if(words.size){
   const known=new Set([...allTerms(),...seeds].flatMap(a=>a[1].split(/\s+/)).map(norm))
   const rare=[...new Set(tokens.filter(w=>/^[א-ת]{5,}$/.test(w)&&!words.has(w)&&!words.has(w.slice(1))&&!known.has(w)))]
   if(rare.length>=2&&rare.length>=tokens.length*.12)return 'מילים נדירות · '+rare.slice(0,3).join(' · ')
  }
  return ''
 }
 function terms(text){
  if(!$('useHints').checked)return []
  const list=[$('topic').value,...allSuggestions(text).map(x=>x.to),...allTerms().map(x=>x[1]),'הרבי אדמו״ר חסידות התוועדות שיחה שיחות גאולה שחרית יחידות שליחות משיח',...seeds.map(x=>x[1])]
  return [...new Set(list.flatMap(s=>s.split(/[\s,]+/).map(norm)).filter(w=>/^[א-ת]{4,24}$/.test(w)))].slice(0,180)
 }
 function hints(text,model){
  if(!$('useHints').checked)return ''
  const prefix=['ctyi','ctyifull'].includes(model)?'אַ חסידישע פאַרברענגען. דער רבי, חסידות, מאמר, שיחה.':'התוועדות חסידית. הרבי, חסידות, מאמר, שיחה, פרשת השבוע, ספירת העומר.'
  const extra=[$('topic').value,...allSuggestions(text).map(x=>x.to),...allTerms().map(p=>p[1])].filter(x=>x&&!prefix.includes(x))
  return [prefix,...new Set(extra)].join(' ').slice(0,300)
 }
 async function request(name,blob,signal,terms=''){
  if(!code)throw Error('חברו את מנוע המחשב באמצעות קוד חיבור.')
  let response
  try{
   response=await fetch('http://127.0.0.1:18761/'+name,{method:'POST',headers:{'X-Kol':code,'X-Terms':encodeURIComponent(terms)},body:blob,referrerPolicy:'no-referrer',redirect:'error',credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(name==='status'?12000:900000)])})
  }catch{throw Error('אין מענה מהמחשב. בדקו שהחלון פתוח ושיש הרשאה לרשת המקומית.')}
  const data=await response.json()
  if(!response.ok)throw Error(({403:'קוד או ספק לא מתאים',409:'המנוע עסוק',424:name==='ctzip'?'נדרשת ערכת ארכיון מעודכנת. הפעילו connect.cmd':'נדרשת התקנת faster-whisper',502:'הספק החזיר שגיאה '+data.upstream})[response.status]||'הבדיקה נכשלה. בדקו הורדה, זיכרון והתקנה במחשב.')
  return data
 }
 async function send(name,blob,signal,text='',context=''){
  if(!native(name))throw Error('מנוע מקומי לא מוכר')
  const hint=hints(text,name)
  const combined=hint&&context?hint.slice(0,95)+' '+context.slice(0,200):hint
  return (await request(name,blob,signal,combined)).text
 }
 function disconnect(){
  code=provider='';$('pairCode').value=''
  $('paired').textContent='מנוע המחשב מנותק · ספקות ימתינו בעורך'
  $('pairStatus').textContent='מנותק'
 }
 $('disconnect').onclick=disconnect
 $('pairGo').onclick=async()=>{
  const value=$('pairCode').value.trim()
  disconnect()
  if(!/^[A-Za-z0-9_-]{24}$/.test(value))return $('pairStatus').textContent='דרוש קוד החיבור בן 24 תווים מהמסוף. אין להזין מפתח API.'
  code=value;$('pairGo').disabled=true
  try{
   const info=await request('status',null,new AbortController().signal)
   if(!code)return
   provider=info.provider
   $('pairStatus').textContent=$('paired').textContent='מחשב מחובר · '+info.device.toUpperCase()+' · '+(provider||'מקומי בלבד')
  }catch(e){disconnect();$('pairStatus').textContent=e.message}
  finally{$('pairGo').disabled=false}
 }
 // Small, uncompressed ZIP. No network dependency or original filenames.
 function zip(files){
  const parts=[],directory=[],enc=new TextEncoder()
  const u16=n=>new Uint8Array([n,n>>>8]),u32=n=>new Uint8Array([n,n>>>8,n>>>16,n>>>24])
  let offset=0
  for(const [name,data] of files){
   let crc=-1
   for(const byte of data){
    crc^=byte
    for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)
   }
   const file=enc.encode(name)
   const header=[u16(20),u16(0),u16(0),u16(0),u16(33),u32(~crc),u32(data.length),u32(data.length),u16(file.length),u16(0)]
   parts.push(u32(0x04034b50),...header,file,data)
   directory.push(u32(0x02014b50),u16(20),...header,u16(0),u16(0),u16(0),u32(0),u32(offset),file)
   offset+=30+file.length+data.length
  }
  const central=new Blob(directory)
  return new Blob([...parts,central,u32(0x06054b50),u16(0),u16(0),u16(files.length),u16(files.length),u32(central.size),u32(offset),u16(0)],{type:'application/zip'})
 }
 const msg=t=>$('reviewMsg').textContent=t
 let items=[]
 const chosen=()=>items.filter(x=>x.check.checked)
 function stopPreview(){
  if(preview){preview.pause();URL.revokeObjectURL(preview.src);preview.remove();preview=null}
 }
 function summary(){
  const selected=chosen(),m=$('route').value,v=vendors[m],manual=m==='manual'
  const seconds=selected.reduce((a,x)=>a+x.stop-x.r.t,0)
  $('reviewSum').textContent=selected.length+' קטעים · '+seconds.toFixed(1)+' שניות'
  const price=m==='gpt'?seconds*.0045/60:m.startsWith('groq')?selected.reduce((s,x)=>s+Math.max(10,x.stop-x.r.t),0)*(m==='groq' ? .04 : .111)/3600:null
  $('routeNote').textContent=v?'יישלח רק שמע מסומן אל '+v+'. ייתכן חיוב לפי חשבונכם. '+(price===null?'בדקו את המחיר בחשבון הספק לפני האישור.':'אומדן בלבד · $'+price.toFixed(5)+' לפי תעריף משוער, לפני מסים ועיגול.'):manual?'קובץ ZIP יכלול רק קטעי שמע מסומנים והנחיות עם זמני הקטעים.':native(m)?'הבדיקה מתבצעת באמצעות התוכנה במחשב. אפשר לבחור רמזים בתור ההקלטות.':'בדפדפן · '+modelSize(m)
  $('reviewRun').textContent=v?'סקירה לפני שליחה':manual?'הורדת חבילה':'בדיקה מקומית'
  $('pairHere').hidden=!(v||native(m))
  $('reviewRun').disabled=!selected.length||!!task||!recording
  if(manual)$('chatTools').open=true
 }
 function fill(){
  stopPreview();items=[]
  const host=$('reviewList'),scope=$('scope').value
  host.replaceChildren()
  doc.rows.forEach((r,i)=>{
   if(scope==='current'&&i!==index)return
   const why=reason(r)
   if(scope==='issues'&&!r.flag&&(!why||r.advice?.length||r.ok||r.checkedLarge))return
   const stop=r.stop>r.t&&Number.isFinite(r.stop)?r.stop:end(i)
   const row=node('label'),check=node('input'),meta=node('span','','grow')
   check.type='checkbox'
   check.disabled=stop-r.t>30||stop<=r.t
   check.checked=!check.disabled&&!items.length
   check.onchange=()=>{if(chosen().length>5){check.checked=false;msg('אפשר לבחור עד חמישה קטעים.')}summary()}
   meta.append(node('bdi',stamp(r.t)+' – '+stamp(stop)),node('small',check.disabled?'נדרש קטע באורך עד 30 שניות':why||'בחירה ידנית'),node('small',body(r).slice(0,80)))
   row.append(check,meta)
   const play=button('האזנה',async e=>{
    e.preventDefault();stopPreview();const file=recording
    try{
     const blob=await AudioFlow.clip(file,r.t,stop,()=>$('assistDialog').open&&file===recording)
     stopPreview();preview=new Audio(URL.createObjectURL(blob));preview.controls=true;preview.id='reviewAudio';$('reviewList').after(preview);await preview.play()
    }catch{msg('לא ניתן לנגן את הקטע. בדקו את חיבור ההקלטה.')}
   })
   play.disabled=!recording||check.disabled
   row.append(play);host.append(row);items.push({r,stop,check,i})
  })
  if(!items.length)host.textContent='אין קטעים מתאימים. אפשר לבחור את הקטע הנוכחי או את כל הקטעים.'
  summary()
 }
 $('pickFive').onclick=()=>{let n=0;for(const x of items)x.check.checked=!x.check.disabled&&n++<5;summary()}
 $('scope').onchange=fill;$('route').onchange=summary
 $('checkAI').onclick=()=>{
  if(job||batchActive)return say('יש לסיים או לעצור את התמלול תחילה.')
  $('route').value=code?'ctlarge':'zip'
  $('scope').value='issues';fill()
  if(!items.length){$('scope').value='current';fill()}
  msg(!recording?'חברו הקלטה בעורך כדי לבדוק קטעים.':'')
  show('assistDialog')
 }
 function propose(r,by,text){
  if(typeof text!=='string'||!text.trim()||text.length>4000)throw Error('התשובה ריקה או ארוכה מדי.')
  const a=r.advice??=[]
  if(!a.some(x=>x.text===text&&x.by===by)){
   if(a.length>=10)throw Error('הקטע כבר מכיל עשר הצעות.')
   a.push({by,text})
  }
 }
 $('importAnswer').onclick=()=>{
  try{
   const entries=JSON.parse($('answer').value.trim().replace(/^```(json)?\s*|\s*```$/g,''))
   if(!Array.isArray(entries)||!entries.length||entries.length>5||new Set(entries.map(x=>x.id)).size!==entries.length)throw Error()
   const rows=entries.map(x=>{
    const r=doc.rows.find(r=>typeof x.id==='string'&&r.reviewId===x.id)
    if(!r||typeof x.text!=='string'||!x.text.trim()||x.text.length>4000||r.advice?.length>=10)throw Error()
    return r
   })
   entries.forEach((x,i)=>propose(rows[i],'תשובה משיחה',x.text.trim()))
   $('answer').value='';resetFilter();select(doc.rows.indexOf(rows[0]));msg('נשמרו הצעות. סגרו את החלון כדי להשוות.')
  }catch{msg('בדקו את מבנה התשובה ואת מזהי הקטעים בפרויקט הזה.')}
 }
 function stop(){
  if(task){task.abort.abort();task.worker?.terminate();task.reject?.(Error('נעצר'))}
  stopPreview()
 }
 $('reviewStop').onclick=stop
 $('assistDialog').onclose=stop
 function lock(busy){
  for(const el of $('assistDialog').querySelectorAll('button,input,select,textarea')){
   if(el.matches('.close,#reviewStop'))continue
   if(busy){el.dataset.was=el.disabled?'1':'';el.disabled=true}
   else el.disabled=!!el.dataset.was
  }
  $('reviewStop').hidden=!busy
 }
 $('reviewRun').onclick=async()=>{
  const rows=chosen(),m=$('route').value,v=vendors[m],file=recording,project=doc
  if(!file||!rows.length||rows.length>5||task||job||batchActive)return
  if(native(m)&&!code)return msg('לחצו על חיבור כדי להפעיל את המנוע במחשב.')
  if(v){
   if(v!==provider||!code)return msg('חברו במסוף את '+v+' תחילה.')
   if(!confirm('לשלוח אל '+v+' את הקטעים המסומנים בלבד?\n'+$('reviewSum').textContent+'\n'+$('routeNote').textContent+'\n'+rows.map(x=>stamp(x.r.t)+' – '+stamp(x.stop)).join('\n')+'\nהשליחה כפופה לתנאי הספק. לא ניתן לבטל בקשה שכבר נשלחה.'))return
  }
  stopPreview()
  const work=task={abort:new AbortController(),batch:true,report:msg}
  const signal=work.abort.signal,active=()=>!signal.aborted&&project===doc&&recording===file
  const files=[],template=[],method=$('route').selectedOptions[0].textContent
  lock(true)
  let n=0
  try{
   for(const {r,stop} of rows){
    if(!active())throw Error('נעצר')
    if(r.advice?.length>=10)throw Error('כבר נשמרו עשר הצעות לקטע.')
    msg('בודק קטע '+(n+1)+' מתוך '+rows.length+' · '+stamp(r.t))
    const blob=await AudioFlow.clip(file,r.t,stop,active)
    if(!active())throw Error('נעצר')
    if(blob.size>44+30*32000||blob.size<44+32000*(stop-r.t-.25))throw Error('משך השמע אינו תואם לקטע. בדקו את ההקלטה.')
    if(m==='manual'){
     const id=crypto.randomUUID()
     files.push([id+'.wav',new Uint8Array(await blob.arrayBuffer())])
     template.push({id,start:r.t,end:stop,text:''})
    }else{
     let text
     if(v)text=(await request(m,blob,signal)).text
     else if(native(m))text=await send(m,blob,signal,r.a)
     else{
      work.worker??=new Worker('recognition.js?v=12')
      const pcm=Float32Array.from(new Int16Array(await blob.arrayBuffer(),44),x=>x/32768)
      work.terms=m==='zip'?terms(r.a):[]
      work.beam=m==='zip'?4:1
      text=await infer(work,m==='zip'?Studio.resample(pcm,.92):pcm,m,languageFor(m))
     }
     if(!active())throw Error('נעצר')
     propose(r,method,text);save()
    }
    n++
   }
   if(m==='manual'){
    const prompt='נא להאזין לכל קובץ בנפרד ולתמלל במדויק בעברית או ביידיש כפי שנאמר. שימו לב להגייה חסידית. אין לתרגם או להשלים מן הזיכרון. סמנו [לא ברור] במקום ניחוש. אם אין גישה לשמע ציינו זאת ואל תמציאו תמליל. החזירו רק מערך JSON לפי התבנית, מלאו את text ושמרו על מזהי הקבצים.\n'+JSON.stringify(template,null,2)
    files.push(['instructions.txt',new TextEncoder().encode(prompt)])
    const a=node('a');a.href=URL.createObjectURL(zip(files));a.download='kol-review.zip'
    rows.forEach((x,i)=>x.r.reviewId=template[i].id)
    save();a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
    msg('החבילה הוכנה. שלחו ידנית לשיחה והחזירו את התשובה כאן. יצירת חבילה חדשה לאותו קטע תחליף את המזהה שלו.')
   }else{
    resetFilter();select(rows[0].i);msg('נשמרו '+n+' הצעות. סגרו את החלון להשוואה בעורך.')
   }
  }catch(e){
   msg((signal.aborted?'נעצר':e.message)+' · הושלמו '+n+'. אין שליחה חוזרת אוטומטית.')
  }finally{
   work.worker?.terminate();task=null;lock(false)
   if(project===doc){render();fill()}
  }
 }
 const accelerate=(blob,signal)=>request('ctzip',blob,signal)
 return {accelerate,zip,native,send,reason,terms,connected:()=>!!code}
})()
