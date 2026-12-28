'use strict'
;(()=>{
 const dialog=$('qualityLab'),pane=$('mixPane'),pack=$('packPane')
 let revision=0,line,project,file,reference,selection=[],rendered='',busy=false
 const same=()=>dialog.open&&line===current()&&doc===project&&recording===file
 const clearTrust=()=>{$('labVerified').checked=$('labRights').checked=false;$('packMsg').textContent=''}
 function tab(data){
  pane.hidden=data;pack.hidden=!data
  $('combine').setAttribute('aria-pressed',String(!data))
  $('preparePack').setAttribute('aria-pressed',String(data))
 }
 function drawMix(m){
  const host=$('mixText'),parts=[],byCol=new Map(m.changes.map(d=>[d.col,d]))
  host.replaceChildren()
  for(let i=0;i<=2*m.source.length;i++){
   const d=byCol.get(i),s=d?d.selection.raw:i%2?m.source[(i-1)/2]:''
   if(!s&&!d)continue
   if(s)parts.push(s)
   const el=node(d?'mark':'span',s||'∅',d&&s!==d.original?'picked':'')
   host.append(el,document.createTextNode(' '))
  }
  rendered=parts.join(' ')
  $('adoptMix').disabled=!rendered||rendered===body(line)||!same()||!!job||batchActive
 }
 async function buildMix(){
  const id=revision,items=$('mixRows'),note=$('mixStatus')
  rendered='';note.textContent='משווה פענוחים…'
  items.replaceChildren();$('mixText').replaceChildren();$('adoptMix').disabled=true
  const examples=doc.rows.filter(r=>r!==line&&r.ok&&!r.flag&&!gap(r)).slice(-300).map(body)
  let quotes=[]
  try{quotes=await Learning.search(line.a)}catch{}
  if(!same()||revision!==id)return
  const inputs=Fusion.rows(line,doc.alt)
  if(doc.altImported)inputs[1].engine=''
  const m=Fusion.merge(inputs,[...examples,...quotes.map(x=>x.text)],[...allTerms(),...Learning.automatic(Learning.speaker()),...seeds])
  if(!m){note.textContent='להשוואה נדרשים שני פענוחים של עד 240 מילים כל אחד. אפשר לייבא תמליל שני או לבדוק את הקטע במנוע נוסף.';return}
  drawMix(m)
  note.textContent=m.channels+' פענוחים · '+m.changes.length+' מקומות שונים · '+examples.length+' קטעי הקשר מאושרים · '+quotes.length+' מקורות שנמצאו'
  for(const d of m.changes){
   const row=node('div','','flex'),buttons=[]
   row.append(node('b','מילה '+(d.at+1)))
   for(const g of d.ranked){
    const pick=button(g.raw||'השמטה',()=>{
     d.selection=g
     for(const [el,opt] of buttons)el.setAttribute('aria-pressed',String(g===opt))
     drawMix(m)
    })
    pick.setAttribute('aria-pressed',String(d.selection===g))
    const box=node('div')
    box.append(pick,node('small',[...g.labels].join(' · ')+(g.dict?' · מילון':'')+(g.context?' · הקשר':'')+(g.sound&&g.raw!==d.original?' · צליל דומה':'')))
    buttons.push([pick,g]);row.append(box)
   }
   const play=button(Studio.validMarks(line)?'שמיעה בהקשר':'שמיעת הקטע',()=>{
    if(same())FocusDesk.listen(Math.max(0,Math.min(m.source.length-1,d.at)-(d.col%2?0:1)),Math.min(m.source.length,d.at+1))
   },'soft')
   play.disabled=!file;row.append(play);items.append(row)
  }
 }
 $('adoptMix').onclick=()=>{
  if(!same()||!rendered||body(line)!==reference||job||batchActive)return
  if((line.ok||line.text!=null)&&!confirm('להחליף את העריכה הנוכחית בטיוטה ולבטל את אישור הקטע?'))return
  dialog.close();edit.value=rendered;change();render();edit.focus()
 }
 $('testMix').onclick=()=>{const draft=same()?rendered:'';dialog.close();$('measure').click();$('accuracy').mixDraft=draft}
 const chosen=()=>selection.filter(v=>v.box.checked)
 const total=arr=>arr.reduce((s,v)=>s+v.stop-v.t,0)
 function stats(){
  clearTrust()
  const active=chosen(),seconds=total(active)
  $('clipStats').textContent=active.length+' קטעים · '+stamp(seconds)
  $('packExport').disabled=!active.length||seconds>1200||busy
  if(seconds>1200)$('packMsg').textContent='בחרו עד 20 דקות לחבילה.'
 }
 function listClips(){
  const host=$('eligible');selection=[];host.replaceChildren()
  if(file&&!doc.demo&&!job&&!batchActive)doc.rows.forEach((r,i)=>{
   const t=r.t,stop=Number.isFinite(r.stop)?r.stop:end(i),text=String(body(r)||'').trim()
   if(!r.ok||r.flag||gap(r)||!text||/[\[\]◇]|<\|/.test(text)||!(stop>t&&stop-t<=30)||doc.rows[i+1]?.t<stop-.001)return
   const label=node('label'),box=node('input')
   box.type='checkbox';box.onchange=stats
   label.append(box,node('span',stamp(t)+' · '+text.slice(0,105)))
   selection.push({box,r,t,stop,text});host.append(label)
  })
  if(!selection.length)host.textContent='נדרשים קובץ שמע מחובר וקטעים מאושרים של עד 30 שניות, עם זמנים ברורים וללא חוסרים. סיימו קודם עיבוד פעיל.'
  $('pickBatch').disabled=!selection.length;stats()
 }
 $('pickBatch').onclick=()=>{
  let s=0
  for(const x of selection){x.box.checked=!x.done&&s+x.stop-x.t<=1200;if(x.box.checked)s+=x.stop-x.t}
  stats()
 }
 $('clearBatch').onclick=()=>{for(const x of selection)x.box.checked=false;stats()}
 for(const id of ['labSpeaker','labGroup','labLang','labSplit'])$(id).oninput=clearTrust
 $('combine').onclick=()=>tab(false)
 $('preparePack').onclick=()=>tab(true)
 $('labOpen').onclick=()=>{
  if(busy)return
  revision++;line=current();project=doc;file=recording;reference=body(line)
  $('labNote').textContent=doc.name+' · '+stamp(line.t)
  $('labSpeaker').value=Learning.speaker()
  if($('labGroup').dataset.key!==doc.name){$('labGroup').dataset.key=doc.name;$('labGroup').value=''}
  show('qualityLab');tab(false);listClips();buildMix()
 }
 dialog.onclose=()=>{revision++;clearTrust();$('eligible').replaceChildren();selection=[]}
 $('packExport').onclick=async()=>{
  const rows=chosen(),msg=$('packMsg'),group=$('labGroup').value.trim(),speaker=$('labSpeaker').value.trim(),lang=$('labLang').value,split=$('labSplit').value
  if(busy||!same()||!file||job||batchActive||!rows.length||total(rows)>1200)return
  if(!speaker||!group||!$('labVerified').checked||!$('labRights').checked){msg.textContent='השלימו את מזהה האירוע, הדובר ושני האישורים.';return}
  const id=revision,active=()=>same()&&id===revision&&!job&&!batchActive
  const entries=[],files=[]
  const fields=[...pack.querySelectorAll('input,select,button'),$('combine')].filter(el=>!el.disabled)
  busy=true;for(const el of fields)el.disabled=true
  try{
   const prefix=crypto.randomUUID()
   for(const {r,t,stop,text} of rows){
    if(!active()||!r.ok||r.flag||body(r).trim()!==text)throw Error('הבחירה השתנתה. פתחו את המעבדה מחדש.')
    msg.textContent='מכין קטע '+(files.length+1)+' מתוך '+rows.length
    const blob=await AudioFlow.clip(file,t,stop,active)
    const bytes=new Uint8Array(await blob.arrayBuffer()),duration=(bytes.length-44)/32000
    if(!active()||duration<=0||duration>30||Math.abs(duration-(stop-t))>.10)throw Error('משך השמע אינו תואם לזמני הקטע. בדקו את הקובץ המחובר.')
    const name=prefix+'-'+files.length,audio='audio/'+name+'.wav'
    entries.push({id:name,audio,group,speaker,lang,split,text,verified:true,trainingAllowed:split==='train',start:t,end:stop})
    files.push([audio,bytes])
   }
   if(!active())return
   files.push(['manifest.jsonl',new TextEncoder().encode(entries.map(e=>JSON.stringify(e)).join('\n')+'\n')])
   const a=node('a');a.href=URL.createObjectURL(Assist.zip(files));a.download='kol-'+split+'-'+prefix.slice(0,8)+'.zip';a.click()
   setTimeout(()=>URL.revokeObjectURL(a.href),30000)
   for(const x of rows){x.done=true;x.box.checked=false}
   stats();msg.textContent='הוכנו '+rows.length+' קטעים. ״בחירת מקבץ״ תדלג עליהם כל עוד החלון פתוח.'
  }catch(e){if(active())msg.textContent=e.message}
  finally{busy=false;for(const el of fields)el.disabled=false;$('packExport').disabled=!chosen().length||total(chosen())>1200}
 }
})()
