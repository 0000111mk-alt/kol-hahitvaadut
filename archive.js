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
   const res=await fetch('kol_archive.py?v=11',{redirect:'error'})
   const body=await res.text()
   if(!res.ok||!body.startsWith('"""Kol archive runner.'))throw Error()
   const bytes=s=>new TextEncoder().encode(s)
   const a=node('a')
   a.href=URL.createObjectURL(Assist.zip([['kol_archive.py',bytes(body)],['start.cmd',bytes(start.replace(/\n/g,'\r\n'))]]))
   a.download='kol-archive.zip';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
   status.textContent='הערכה מוכנה. חלצו את שני הקבצים לאותה תיקייה.'
  }catch{status.textContent='לא ניתן להכין את הערכה. בדקו את החיבור ונסו שוב.'}
 }
})()
