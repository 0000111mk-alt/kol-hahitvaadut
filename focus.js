'use strict'
window.FocusDesk=(()=>{
 let expanded=false,lastRow,weak=[],cursor=-1,playing=-1,words=[],diffs=[],lastTyped=0,lastChanged
 let scheduled,teachRows=[]
 function changesToLearn(){
  const r=current()
  if(doc.demo||!r.text||r.text===r.a||gap(r))return []
  const known=new Set([...allTerms(),...seeds].map(([x,y])=>norm(x)+'|'+norm(y)))
  const trim=s=>s.replace(/^[^א-תa-z0-9]+|[^א-תa-z0-9]+$/gi,'')
  const result=[]
  for(const d of Studio.compare(r.a,r.text)){
   const x=trim(d.from),y=trim(d.to),key=norm(x)+'|'+norm(y)
   if(!x||!y||known.has(key)||norm(x)===norm(y)||x.length>80||y.length>80||x.split(/\s+/).length>5||y.split(/\s+/).length>5)continue
   known.add(key);result.push([x,y])
  }
  return result
 }
 function refreshTeach(){
  const rows=changesToLearn()
  $('teach').hidden=!rows.length
  $('learnEdit').textContent='בחירת תיקונים למילון ('+rows.length+')'
 }
 $('learnEdit').onclick=()=>{
  $('onlyVoice').hidden=!Learning.speaker();$('onlyVoiceCheck').checked=!!Learning.speaker()
  $('teachNote').textContent='';$('teachable').replaceChildren()
  teachRows=changesToLearn().map(([x,y])=>{
   const label=node('label','','flex'),check=node('input')
   check.type='checkbox'
   label.append(check,node('span',x+' ← '+y,'grow'))
   $('teachable').append(label)
   return {check,x,y}
  })
  show('teachDialog')
 }
 $('teachSave').onclick=()=>{
  const items=teachRows.filter(x=>x.check.checked)
  if(!items.length)return $('teachNote').textContent='בחרו ביטוי אחד לפחות.'
  if($('onlyVoiceCheck').checked&&Learning.speaker()){
   if(!Learning.learn(current(),true,items.map(p=>[p.x,p.y])))return
   save();$('teachDialog').close();say('התיקונים נשמרו רק לדובר '+Learning.speaker());return
  }
  if(doc.dict.length+items.length>500)return $('teachNote').textContent='אין מספיק מקום במילון האישי. ניתן לשמור עד 500 ביטויים.'
  for(const {x,y} of items)doc.dict.unshift([x,y])
  save();$('teachDialog').close();window.render()
  say('נוספו למילון האישי '+items.length+' תיקונים. לא שונו קטעים אחרים.')
 }
 function remember(r,force=false){
  if(!force&&body(r)===edit.value)return
  const now=Date.now()
  if(force||lastChanged!==r||document.activeElement!==edit||now-lastTyped>1200){
   const history=r.history??=[]
   history.push({s:body(r),ok:!!r.ok,original:r.text==null})
   if(history.length>8)history.shift()
  }
  lastChanged=r;lastTyped=now
  $('undoEdit').disabled=false
 }
 $('undoEdit').onclick=()=>{
  const r=current(),old=r.history?.pop()
  if(!old)return
  if(old.original)delete r.text
  else r.text=old.s
  r.ok=old.ok;lastChanged=null;save();window.render()
 }
 const issue=r=>!!r.flag||!r.ok&&(gap(r)||!!r.reason||different(r)||!!r.advice?.length||r.signal?.weak>=3&&r.signal.weak/r.signal.count>=.08)
 $('priority').onclick=()=>{
  const host=$('ranked')
  host.replaceChildren()
  const top=doc.rows.map((r,i)=>{
   const ratio=r.signal?.count?r.signal.weak/r.signal.count:0
   const risk=r.flag?4:gap(r)?3:Math.min(1,ratio||0)+(different(r)||r.reason||r.advice?.length ? .02 : 0)
   return {i,r,risk}
  }).filter(({r,risk})=>(!r.ok||r.flag)&&risk>0).sort((a,b)=>b.risk-a.risk).slice(0,12)
  for(const {r,i} of top){
   const label=r.flag?'לחזרה':gap(r)?'חסר':different(r)?'הבדלים בנוסח':r.reason||'חלופות קרובות'
   const btn=button('',()=>{$('priorities').close();resetFilter();select(i,true)},'version')
   btn.append(node('b',stamp(r.t)+' · '+label),node('span',body(r).slice(0,115)))
   host.append(btn)
  }
  if(!top.length)host.append(node('p','אין כרגע קטעים עם סימני ספק לדירוג.'))
  show('priorities')
 }
 function summary(){
  const pending=doc.rows.filter(issue).length
  const approved=doc.rows.filter(r=>r.ok).length
  $('reviewTitle').textContent=pending?'קטעים לבדיקה · '+pending:'אין ספקות מסומנים'
  $('reviewMeta').textContent='אושרו '+approved+' מתוך '+doc.rows.length+' · '+doc.rows.filter(r=>r.flag).length+' סומנו לחזרה'
  $('flag').textContent=current().flag?'הסרת הסימון':'סימון לחזרה'
  $('flag').setAttribute('aria-pressed',String(!!current().flag))
  $('goRisk').disabled=!pending
  $('undoEdit').disabled=!current().history?.length
 }
 $('flag').onclick=()=>{current().flag=!current().flag;save();window.render()}
 $('goRisk').onclick=()=>{
  for(let j=1;j<=doc.rows.length;j++){
   const i=(index+j)%doc.rows.length
   if(issue(doc.rows[i])){resetFilter();select(i,true);return}
  }
 }
 const finish=r=>Number.isFinite(r.stop)&&r.stop>r.t?r.stop:end(index)
 function listen(lo,hi){
  if(!recording)return say('חברו את קובץ ההקלטה לניגון.')
  const r=current(),[from,to]=Studio.span(r,lo,hi,finish(r))
  if(recording.read)return remotePlay(from,to)
  if(from>=audio.duration)return say('הזמן אינו מתאים להקלטה המחוברת.')
  audio.pause();loopFrom=from;limit=to;audio.currentTime=from;play()
 }
 function paintWords(){
  const r=current(),host=$('wordTrack')
  host.replaceChildren();weak=[];words=[];playing=-1;cursor=-1
  $('focus').hidden=!Studio.validMarks(r)
  if($('focus').hidden)return
  const proposals=suggest(r.a,allTerms())
  const tokens=Studio.tokens(r.a)
  tokens.forEach(({raw,at},i)=>{
   const b=button(raw,()=>listen(i,i+1),'timed')
   b.title=stamp(r.t+r.marks[i][0]/1000)+' · שמיעה בהקשר'
   if(r.marks[i][2]||diffs.some(d=>d.lo<=i&&d.hi>i)||proposals.some(x=>x.start<at+raw.length&&x.start+x.from.length>at)){
    weak.push(i);b.classList.add('doubt')
   }
   b.disabled=!recording
   host.append(b,document.createTextNode(' '));words.push(b)
  })
  $('jumpWeak').disabled=!weak.length||!recording
  $('hintListen').textContent=recording?'לחצו לשמיעה בהקשר. בכתום מסומנות מילים לבדיקה בנוסח המקורי.':'חברו את ההקלטה כדי לשמוע מילים בלחיצה.'
 }
 $('jumpWeak').onclick=()=>{
  if(!weak.length)return
  cursor=(cursor+1)%weak.length
  const i=weak[cursor]
  words[i].focus({preventScroll:true});listen(i,i+1)
 }
 function highlight(){
  if(!words.length||recording?.read||!current().marks)return
  const r=current(),pos=(audio.currentTime-r.t)*1000+300
  let i=r.marks.findLastIndex(t=>t[0]<=pos)
  if(audio.paused||i<0||pos>r.marks[i][1]+850)i=-1
  if(i!==playing){
   words[playing]?.classList.remove('sounding');playing=i;words[i]?.classList.add('sounding')
  }
 }
 audio.addEventListener('timeupdate',highlight)
 audio.addEventListener('pause',highlight)
 function paintDiff(){
  const host=$('changes'),r=current()
  host.replaceChildren();$('choices').hidden=!diffs.length
  $('moreDiff').hidden=diffs.length<=3;$('moreDiff').textContent=expanded?'צמצום':'כל ההבדלים ('+diffs.length+')'
  for(const d of diffs.slice(0,expanded?diffs.length:3)){
   const row=node('div','','delta flex'),box=node('div','','grow')
   const left=node('span',d.from),right=node('b',d.to)
   box.append(left,document.createTextNode(' ← '),right,node('small',d.by.join(' · ')))
   const hear=button('שמיעה',()=>listen(d.lo,d.hi),'bare')
   hear.disabled=!recording
   const use=button('החלפה',()=>{
    if(current()!==r)return
    const next=Studio.replacement(r,d)
    if(next==null)return
    lastChanged=null;edit.value=next;change();paintDiff();summary()
    $('diffState').textContent='הביטוי הוחלף בטיוטה בלבד.'
   },'soft')
   if(Studio.replacement(r,d)==null){use.disabled=true;use.textContent='נערך';use.title='הביטוי הוחלף או שמיקומו אינו חד־משמעי'}
   row.append(box,hear,use);host.append(row)
  }
 }
 $('moreDiff').onclick=()=>{expanded=!expanded;paintDiff()}
 function render(){
  const r=current()
  if(lastRow!==r){expanded=false;lastRow=r;lastChanged=null;$('whole').open=!Studio.validMarks(r)}
  $('diffState').textContent=''
  diffs=Studio.options(r);summary();paintWords();paintDiff();refreshTeach()
 }
 function typing(){
  clearTimeout(scheduled)
  scheduled=setTimeout(()=>{summary();paintDiff();refreshTeach()},180)
 }
 $('vtt').onclick=()=>{
  const ts=t=>srtStamp(t).replace(',','.')
  const captions=doc.rows.map((r,i)=>ts(r.t)+' --> '+ts(end(i))+'\n'+body(r).replace(/[\r\n]+/g,' ').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'))
  download('vtt','WEBVTT\n\n'+captions.join('\n\n')+'\n')
 }
 $('readable').onclick=()=>download('txt',doc.rows.map(body).join('\n\n'),'kol-reading')
 $('report').onclick=()=>{
  const lines=doc.rows.flatMap((r,i)=>{
   if(!issue(r)&&!Assist.reason(r))return []
   return ['['+stamp(r.t)+'–'+stamp(end(i))+'] '+(Assist.reason(r)||'לבדיקה')+'\n'+body(r)+'\n'+Studio.options(r).map(d=>d.from+' ← '+d.to).join(' · ')]
  })
  download('txt',lines.join('\n\n')||'אין ספקות מסומנים','kol-review')
 }
 render()
 return {render,remember,typing,listen}
})()
