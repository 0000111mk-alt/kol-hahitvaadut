'use strict'
;(()=>{
 const input=$('reference'),scores=$('scores')
 $('measure').onclick=()=>show('accuracy')
 $('accuracy').onclose=()=>{input.value='';scores.replaceChildren()}
 input.oninput=()=>scores.replaceChildren()
 $('useEdit').onclick=()=>{input.value=body(current());scores.replaceChildren()}
 $('score').onclick=()=>{
  const r=current(),seen=new Set()
  scores.replaceChildren()
  const readings=[['מקור',r.a],['מילון לפי הקשר',r.reading||Studio.reader(allTerms())(r.a)],['מנוע שני',r.b],['בדיקה חוזרת',r.second],...(r.passes||[]).map(p=>[p.label,p.text]),['עריכה',r.text]]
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
 $('archiveDownload').onclick=async()=>{
  const status=$('archiveStatus')
  try{
   status.textContent='מכין ערכה…'
   const res=await fetch('kol_archive.py?v=12',{redirect:'error'})
   const body=await res.text()
   if(!res.ok||!body.startsWith('"""Kol archive runner.'))throw Error()
   const bytes=s=>new TextEncoder().encode(s)
   const a=node('a')
   let launcher=start
   if($('archiveMode').value!=='fast'){
    const model=$('archiveMode').value==='large'?'large':'turbo'
    const extra=' --mode parallel --check-model '+model+' --every 4'
    launcher=start.replace('import av,numpy,sherpa_onnx','import av,numpy,sherpa_onnx,faster_whisper')
      .replace(' numpy av ||',' numpy av faster-whisper ||').replace('--choose --retry','--choose --retry'+extra)
   }
   const helper=await fetch('kol_bridge.py?v=12',{redirect:'error'})
   const bridge=await helper.text()
   if(!helper.ok||!bridge.includes("Local, single-user ASR"))throw Error()
   const connect=launcher.replace(/kol_archive.py --choose --retry[^\n]*/,'kol_bridge.py')
   const cmd=s=>bytes(s.replace(/\n/g,'\r\n'))
   a.href=URL.createObjectURL(Assist.zip([['kol_archive.py',bytes(body)],['kol_bridge.py',bytes(bridge)],['start.cmd',cmd(launcher)],['connect.cmd',cmd(connect)]]))
   a.download='kol-archive.zip';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
   status.textContent='הערכה מוכנה. חלצו את כל הקבצים לאותה תיקייה.'
  }catch{status.textContent='לא ניתן להכין את הערכה. בדקו את החיבור ונסו שוב.'}
 }
})()
