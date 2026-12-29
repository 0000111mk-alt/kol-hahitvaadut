'use strict'
;(()=>{
 const input=$('reference'),scores=$('scores')
 $('measure').onclick=()=>show('accuracy')
 $('accuracy').onclose=()=>{input.value='';$('accuracy').mixDraft='';scores.replaceChildren()}
 input.oninput=()=>scores.replaceChildren()
 $('useEdit').onclick=()=>{input.value=body(current());scores.replaceChildren()}
 $('score').onclick=()=>{
  const r=current(),seen=new Set()
  scores.replaceChildren()
  const readings=[['מקור',r.a],['מילון לפי הקשר',r.reading||Studio.reader(allTerms())(r.a)],['מנוע שני',r.b],['בדיקה חוזרת',r.second],...(r.passes||[]).map(p=>[p.label,p.text]),['עריכה',r.text],['שילוב טיוטות',$('accuracy').mixDraft]]
  for(const [label,s] of readings){
   if(!s||seen.has(s))continue
   seen.add(s)
   const result=Studio.wer(input.value,s)
   if(!result){scores.textContent='הזינו נוסח ייחוס של מילה אחת עד 500 מילים. אפשר למדוד קטעים של עד 650 מילים.';return}
   const {words,errors,sub,del,ins}=result
   const item=node('p')
   item.append(node('b',label+' · '+(100*errors/words).toFixed(1)+'%'),node('br'),
    node('span',errors+' טעויות ביחס ל־'+words+' מילים · '+sub+' החלפות, '+del+' השמטות, '+ins+' תוספות'))
   scores.append(item)
  }
 }
 const start=String.raw`@echo off
setlocal
cd /d "%~dp0" || goto failed
if not exist ".venv\Scripts\python.exe" (
  py -3 -m venv .venv || goto failed
)
set "PY=.venv\Scripts\python.exe"
"%PY%" -c "import av,numpy,sherpa_onnx" 2>nul || (
  "%PY%" -m pip install --only-binary=:all: sherpa-onnx==2.0.4 numpy av || goto failed
)
"%PY%" kol_archive.py --choose --retry
if errorlevel 1 goto failed
pause
exit /b 0
:failed
echo Check Python 3.12, network, disk space and the output folder.
pause
exit /b 1
`
 const mode=()=>$('archiveMode').value
 const cascade=()=>['cascade-he','cascade-yi'].includes(mode())
 const direct=()=>['heFull','yi','yi-large'].includes(mode())
 function options(){
  const fast=mode()==='fast'
  $('gpuField').hidden=fast
  $('batchField').hidden=!direct()&&!cascade()
  $('cascadeBox').hidden=!cascade()
  $('riskField').hidden=fast||direct()||cascade()
  $('marginField').hidden=direct()||cascade()
  if(cascade()){ $('kitInfo').textContent='Turbo מתמלל לפי הפסקות בדיבור. Large בודק קטעים קשים ושומר נוסח נוסף. הורדה ראשונה עד כ־4.7 ג״ב למודלים. נדרש זיכרון לשניהם. התחילו בקטע אחד בכל פעם.';return }
  $('kitInfo').textContent=fast?'פועל על המעבד. אין צורך בכרטיס גרפי.':
   'בהפעלה ראשונה יירדו גם ספריית התמלול ומשקלים של כ־'+(['turbo','cross','yi'].includes(mode())?'1.6':'3.1')+' ג״ב. '+(direct()?'הגדלת מספר הקטעים במקביל דורשת יותר זיכרון.':'הנוסח הראשון נשמר. חפשו את החלופות בקובץ JSON.')
 }
 $('archiveMode').onchange=options;options()
 function command(){
  const flags=['--channel',$('labChannel').value]
  if($('labEnhance').checked)flags.push('--enhance')
  if(!direct()&&!cascade()&&$('labMargin').checked)flags.push('--overlap-ms','500')
  if(mode()!=='fast'){
   if($('labGpu').checked)flags.push('--cuda')
   if(cascade()){
    flags.push('--mode','cascade','--language',mode().slice(-2),'--batch-size',$('labBatch').value)
    flags.push('--review-beam',$('cascadeBeam').value)
    if($('cascadeAll').checked)flags.push('--check-all')
    if($('cascadeAdopt').checked)flags.push('--adopt')
   }else if(direct())flags.push('--mode',mode()==='heFull'?'large':mode(),'--batch-size',$('labBatch').value)
   else{
    flags.push('--mode','parallel','--check-model',mode()==='cross'?'yi':mode())
    if($('risk').value==='adaptive')flags.push('--adaptive')
    else flags.push('--every',$('risk').value==='all'?'1':'4')
   }
  }
  return flags.join(' ')
 }
 $('archiveDownload').onclick=async()=>{
  const status=$('archiveStatus')
  try{
   status.textContent='מכין ערכה…'
   const res=await fetch('kol_archive.py?v=15',{redirect:'error'})
   const body=await res.text()
   if(!res.ok||!body.startsWith('"""Kol archive runner.'))throw Error()
   const bytes=s=>new TextEncoder().encode(s)
   const a=node('a')
   let launcher=start.replace('--choose --retry','--choose --retry '+command())
   if(mode()!=='fast'){
    launcher=launcher.replace('import av,numpy,sherpa_onnx',"import av,numpy,sherpa_onnx,faster_whisper,importlib.metadata; assert importlib.metadata.version('faster-whisper') == '1.2.1'")
      .replace(' numpy av ||',' numpy av faster-whisper==1.2.1 ||')
   }
   const kit=await Promise.all(['kol_lab.py','kol_train.py','TRAINING.md','ARCHIVE.md','LAB.md'].map(async path=>{
    const r=await fetch(path+'?v=15',{redirect:'error'})
    const s=await r.text()
    if(!r.ok||!s.startsWith(path.endsWith('.py')?'"""':'#'))throw Error()
    return [path,bytes(s)]
   }))
   const helper=await fetch('kol_bridge.py?v=15',{redirect:'error'})
   const bridge=await helper.text()
   if(!helper.ok||!bridge.includes("Local, single-user ASR"))throw Error()
   const connect=launcher.replace(/kol_archive.py --choose --retry[^\n]*/,'kol_bridge.py')
   const cmd=s=>bytes(s.replace(/\n/g,'\r\n'))
   a.href=URL.createObjectURL(Assist.zip([...kit,['kol_archive.py',bytes(body)],['kol_bridge.py',bytes(bridge)],['start.cmd',cmd(launcher)],['connect.cmd',cmd(connect)]]))
   a.download='kol-archive.zip';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
   status.textContent='הערכה מוכנה. חלצו את כל הקבצים לאותה תיקייה.'
  }catch{status.textContent='לא ניתן להכין את הערכה. בדקו את החיבור ונסו שוב.'}
 }
})()
