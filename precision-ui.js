'use strict'
// Offer the same analysis on historical drafts, including archive imports.
// Compare-and-swap: intervening edits, even an intentional blank, always win.
;(()=>{
 let source,results=[],pos=0,prior=[],jobId=0,parallel=false
 const modal=$('precisionDesk'),limit=6
 const matches=(x)=>doc===source&&doc.rows[x.i]===x.r&&!x.r.ok&&body(x.r)===x.before&&x.r.a===x.original
 function renderPage(){
  const host=$('precisionList');host.replaceChildren()
  let count=results.filter(matches).length
  host.scrollTop=0
  $('precisionStats').textContent=parallel?(count?'נמצאו '+count+' קטעים עם הבדלים ממוקדים. בחרו רק הצעות שתואמות לשמע.':'לא נמצאו הבדלים נוספים עם התאמה בטוחה משני הצדדים.'):count?'מוצעים שינויים ב־'+count+' קטעים. אפשר לבטל כל בחירה לפני ההחלה.':'אין שינויים נוספים להחלה.'
  for(let x of results.slice(pos,pos+limit)){
   const box=node('section','','proposal')
   const head=node('label','','flex'),choice=node('input')
   choice.type='checkbox';choice.disabled=!matches(x);choice.checked=!choice.disabled&&x.include
   choice.onchange=()=>{x.include=choice.checked;controls()}
   head.append(choice,node('b',stamp(x.r.t)+' · קטע '+(x.i+1)))
   box.append(head,node('p',x.before,'was'),node('p',x.next,'now'))
   if(x.evidence)for(const c of x.evidence){
    const q=node('blockquote',c.context)
    q.append(node('small','מילה '+c.word+' בטקסט המקביל'))
    box.append(q)
   }
   if(x.why)box.append(node('small',x.why))
   box.append(button('לעיון בקטע',()=>{modal.close();resetFilter();select(x.i,true)},'bare'))
   host.append(box)
  }
  controls()
 }
 function controls(){
  $('precisionPrev').hidden=pos<=0
  $('precisionNext').hidden=pos+limit>=results.length
  const eligible=results.filter(x=>x.include&&matches(x)).length
  $('precisionApply').disabled=!eligible
  $('precisionApply').textContent='החלת '+eligible+' הצעות'
  $('precisionUndo').hidden=!prior.some(x=>x.doc===doc&&x.r.text===x.next&&!x.r.ok)
 }
 async function scan(useSource=false){
  parallel=useSource===true
  const token=++jobId
  source=doc;pos=0;results=[]
  $('precisionStats').textContent='בודק את התמליל…'
  $('precisionList').replaceChildren();controls()
  if(!modal.open)modal.showModal()
  const dict=[...allTerms(),...Learning.automatic(doc.speaker)],read=Studio.reader(dict)
  let witness
  if(parallel){
   const input=$('parallelInput').value
   try{
    witness=ParallelText.build(input)
    if(witness.words<7)throw Error('הוסיפו נוסח מקביל ארוך יותר כדי לאתר התאמות.')
   }catch(e){$('precisionStats').textContent=e.message;return}
  }
  for(let i=0;i<source.rows.length;i++){
   if(i%60===0){
    $('precisionStats').textContent='בודק '+i+' מתוך '+source.rows.length
    await new Promise(res=>setTimeout(res,0))
    if(token!==jobId||!modal.open||source!==doc)return
   }
   const r=source.rows[i]
   if(r.ok||r.parallelReading||r.history?.length||Object.hasOwn(r,'text')&&r.text!==r.reading&&r.text!==r.machineDraft)continue
   const before=body(r)
   if(parallel){
    const m=witness.match(before)
    if(m)results.push({r,i,before,original:r.a,next:m.next,evidence:m.changes,include:false})
    continue
   }
   const p=Precision.proposal(source.rows,i,dict,read)
   if(p.text!==before&&p.text!==r.a&&!r.machineDraft)results.push({r,i,before,original:r.a,next:p.text,why:[...new Set(p.changes.map(c=>c.reason))].join(' · '),include:true})
  }
  renderPage()
 }
 $('parallelFile').onchange=async e=>{
  const f=e.target.files[0]
  if(!f)return
  if(f.size>4500000){$('precisionStats').textContent='בחרו קובץ טקסט קטן יותר.';return}
  try{
   const s=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer())
   if(modal.open&&e.target.files[0]===f)$('parallelInput').value=s
  }catch{$('precisionStats').textContent='נדרש קובץ טקסט בקידוד UTF-8.'}
 }
 $('parallelScan').onclick=()=>scan(true)
 $('dictionaryScan').onclick=()=>scan()
 $('precisionOpen').onclick=()=>scan()
 $('precisionNext').onclick=()=>{pos+=limit;renderPage();modal.scrollTop=0}
 $('precisionPrev').onclick=()=>{pos=Math.max(0,pos-limit);renderPage();modal.scrollTop=0}
 $('precisionApply').onclick=()=>{
  const batch=results.filter(x=>x.include&&matches(x))
  if(!batch.length)return
  prior=batch.map(x=>{
   const keep={doc,r:x.r,next:x.next}
   for(const k of ['text','reading','parallelReading'])if(Object.hasOwn(x.r,k))keep[k]=x.r[k]
   if(x.evidence)x.r.parallelReading=x.r.text=x.next
   else x.r.reading=x.r.text=x.next
   return keep
  })
  save();render();renderPage()
  $('precisionStats').textContent='עודכנו '+batch.length+' טיוטות. המקור נשמר. אפשר לבטל את הסבב האחרון עד טעינה מחדש.'
 }
 $('precisionUndo').onclick=()=>{
  for(const x of prior){
   if(doc!==x.doc||x.r.ok||x.r.text!==x.next||x.r.reading!==x.next&&x.r.parallelReading!==x.next)continue
   for(const k of ['text','reading','parallelReading'])if(Object.hasOwn(x,k))x.r[k]=x[k];else delete x.r[k]
  }
  prior=[];save();render();scan(parallel)
 }
 modal.addEventListener('close',()=>{jobId++;results=[];$('parallelInput').value='';$('parallelFile').value='';$('parallelPanel').open=false;$('precisionList').replaceChildren()})
})()
