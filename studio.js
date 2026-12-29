'use strict'
// Pure helpers shared by the editor, file queue and regression tests.
const Studio=(()=>{
 const E=typeof Engine!=='undefined'?Engine:require('./engine.js')
 const tokens=s=>Array.from(s.matchAll(/\S+/gu),m=>({raw:m[0],at:m.index,n:E.norm(m[0])}))
 function compare(source,alternative){
  const a=tokens(source),b=tokens(alternative)
  if(a.length>240||b.length>240||!a.length||!b.length)return []
  const cells=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1))
  for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)
   cells[i][j]=a[i].n===b[j].n?1+cells[i+1][j+1]:Math.max(cells[i+1][j],cells[i][j+1])
  let i=0,j=0,x=0,y=0
  const diffs=[]
  function flush(){
   if(i===x&&j===y)return
   let lo=x,hi=i,left=y,right=j
   // Anchor insertions and omissions to a real neighbouring word so playback and replacement are unambiguous.
   if(i===x||j===y){
    if(x>0&&y>0){lo--;left--}
    else if(i<a.length&&j<b.length){hi++;right++}
    else return
   }
   if(hi-lo>12||right-left>12)return
   const start=a[lo].at,end=a[hi-1].at+a[hi-1].raw.length
   diffs.push({lo,hi,start,end,from:source.slice(start,end),to:b.slice(left,right).map(z=>z.raw).join(' ')})
  }
  while(i<a.length||j<b.length){
   if(i<a.length&&j<b.length&&a[i].n===b[j].n){flush();x=++i;y=++j}
   else if(i<a.length&&(j===b.length||cells[i+1][j]>=cells[i][j+1]))i++
   else j++
  }
  flush()
  return diffs
 }
 function options(row){
  const sources=[[row.reading,"מילון לפי הקשר"],[row.b,'השוואה'],[row.second,'בדיקה חוזרת'],...(row.passes||[]).map(p=>[p.text,p.label]),...(row.advice||[]).map(x=>[x.text,x.by])]
  const groups=new Map()
  for(const [s,by] of sources){
   if(!s||s===row.a||/^\[/.test(s))continue
   for(const change of compare(row.a,s)){
    const key=[change.start,change.end,E.norm(change.to)].join('/')
    if(!groups.has(key))groups.set(key,{...change,by:[]})
    groups.get(key).by.push(by)
   }
  }
  return [...groups.values()].sort((a,b)=>a.start-b.start||b.by.length-a.by.length)
 }
 function validMarks(r){
  return Array.isArray(r.marks)&&r.marks.length>0&&r.marks.length<=600&&r.marks.length===tokens(r.a).length&&r.marks.every((m,i)=>Array.isArray(m)&&m.length===3&&m.every(Number.isFinite)&&m[0]>=0&&m[1]>=m[0]&&m[1]<=30000&&(!i||m[0]>=r.marks[i-1][0]))
 }
 function span(r,lo,hi,stop){
  if(!validMarks(r)||lo<0||hi<=lo||hi>r.marks.length)return [r.t,stop]
  return [Math.max(r.t,r.t+r.marks[lo][0]/1000-.85),Math.min(stop,r.t+r.marks[hi-1][1]/1000+.65)]
 }
 function replacement(r,d){
  const s=r.text??r.a
  if(s===r.a)return s.slice(0,d.start)+d.to+s.slice(d.end)
  const pos=s.indexOf(d.from)
  if(pos<0||s.lastIndexOf(d.from)!==pos||r.a.indexOf(d.from)!==r.a.lastIndexOf(d.from))return null
  const w=tokens(s).filter(t=>t.at>=pos&&t.at<pos+d.from.length)
  if(w[0]?.at!==pos||w.at(-1).at+w.at(-1).raw.length!==pos+d.from.length)return null
  return s.slice(0,pos)+d.to+s.slice(pos+d.from.length)
 }
 function resample(pcm,ratio){
  if(ratio===1)return pcm.slice()
  const out=new Float32Array(Math.floor(pcm.length/ratio))
  for(let i=0;i<out.length;i++){
   const p=i*ratio,j=Math.floor(p)
   out[i]=pcm[j]+((pcm[j+1]??pcm[j])-pcm[j])*(p-j)
  }
  return out
 }
 // Keep editorial fields only where the original, start and end still agree.
 function merge(rows,draft){
  const out=structuredClone(rows)
  if(!draft||draft.rows.length>rows.length)return out
  for(let i=0;i<draft.rows.length;i++){
   const r=out[i],s=draft.rows[i]
   if(r.a!==s.a||r.t!==s.t||r.stop!==s.stop)continue
   if((r.reading||r.machineDraft)&&!Object.hasOwn(s,'text'))delete r.text
   for(const k of ['ok','text','reading','parallelReading','second','advice','reviewId','history','flag'])if(Object.hasOwn(s,k))r[k]=structuredClone(s[k])
   if(draft.altImported&&s.b!=null)r.b=s.b
  }
  return out
 }
 // Offer a separate Chabad reading. Match whole spoken forms without joining across punctuation.
 const readings=[
  ['יוטס קיסלב','י״ט כסלו'],['ווטסקיסלב','י״ט כסלו'],['ביוטס קיסלב','בי״ט כסלו'],['ביוטסקיסלב','בי״ט כסלו'],
  ['יוטסקיסלב','י״ט כסלו'],['שמיני עצרס','שמיני עצרת'],['בשמיני עצרס','בשמיני עצרת'],
  ['פאברינג','פארברענגען'],['פאברענגען','פארברענגען'],
  ['הרבה בעצמו','הרבי עצמו'],['אמר אדמור זקן','אמר אדמו״ר הזקן'],['אומר אדמור זקן','אומר אדמו״ר הזקן'],
  ['אדמור זקן','אדמו״ר הזקן'],['אדמור הזוקן','אדמו״ר הזקן'],['האדמור הזוקן','האדמו״ר הזקן'],
  ['יוד גימל מידות','י״ג מידות'],['יוד גימל מידס','י״ג מידות'],['מידס הרחמים','מידות הרחמים'],
  ['פרשס','פרשת'],['בפרשס','בפרשת'],['שיחס','שיחות'],['פרברין','פארברענגען'],
  ['פברינגן','פארברענגען'],['פארברינגן','פארברענגען'],['פאבריינגן','פארברענגען'],
  ['מסנגדים','מתנגדים'],['המסנגדים','המתנגדים'],
  ['אלטער רעבע','אלטער רבי'],['האדמור הזקן','האדמו״ר הזקן'],
  ['יוד טס כסלו','י״ט כסלו'],['יוטס כסלו','י״ט כסלו'],['יוט כסלו','י״ט כסלו'],
  ['יוד שבט','י׳ שבט'],['חוידש','חודש'],['לחוידש','לחודש'],
  ['אביידס השם','עבודת השם'],['עבוידס השם','עבודת השם'],
  ['קיסליו','כסלו'],['כיסלב','כסלו'],['קיסלב','כסלו'],['חוידש קיסליו','חודש כסלו'],
  ['קאי אינש','קאי איניש'],['אדעתא דרבה','אדעתא דרביה'],['אדמור הזקן','אדמו״ר הזקן'],
  ['נבואה שהוא צריכה','נבואה שהוצרכה'],['נבואה שלא צריכה לדורות','נבואה שלא הוצרכה לדורות'],
  ['הקדוש ברוכו','הקדוש ברוך הוא'],['לקדוש ברוכו','לקדוש ברוך הוא'],
  ...E.seeds.filter(([s])=>/^(?:התוועדוס|פרשס|פארשאס|שבת קוידש|מאמר |לקוטי |ליקוטי |יחיד|שיח|פנימיוס|עבודס|קבולס|ביטול |מסירס|אחדוס|אהבס|תפילס|מתן תוירה|ראש חוידש|פארבר|פברנ|בגשמיוס|ברוחניוס|חסידס)/.test(s))]
 for(const verb of ['אמר','אומר','מספר','הזכיר','כותב','כתב','הסביר','מבאר','הורה','ענה','דיבר','סיפר','הוסיף','מצטט','ציטט','שאל','מסביר','היה אומר','מסיים','התחיל','בירך','מקבל','נתן','זעק','עצר','מוציא','הגיע','נעמד','עומד','מחייך','שואל','מתחיל','הסתכל','חייך','הסביר','ביקש','דרש','עצמו','מדבר','התוועד','מחלק','התבטא']){
  for(const variant of ['הרבה','הרבע','הרבא','הראבי','הריבה','הרבהי','הראבה','הרביי','הרעבע','הרעבי']){
   readings.push([variant+' '+verb,'הרבי '+verb],['ש'+variant+' '+verb,'שהרבי '+verb])
  }
 }
 const domainRisk=s=>/(?:^|[^א-ת])(?:[ובלכהמש]?(?:קיסלב|כיסלב|קיסליו)|[ובלכהמש]?(?:חוידש|חידש) (?:טבת|קיסלב|כיסלב|כסלו)|ש?הר(?:בה|בע|בא|ביי) (?:אומר|אמר|מספר|סיפר|מבאר|כותב|הסביר|הורה)|(?:הרב|הרבי|אדמו[״"]?ר) (?:מראש|מהראש|מרש)|(?:עבודס|אביידס|עבוידס) (?:השם|התפילה|הקודש))(?![א-ת])/.test(s)
 function reader(custom=[],builtins=true){
  const map=new Map()
  for(const [a,b] of [...(builtins?readings:[]),...custom]){
   if(!a||!b||a.length>80||b.length>100)continue
   const k=a.trim().split(/\s+/).map(E.norm)
   if(k.length>5||k.some(x=>!x)||k.join(' ')===b.split(/\s+/).map(E.norm).join(' '))continue
   map.set(k.join(' '),b)
  }
  return s=>{
   if(!s||s.includes('['))return s
   const w=tokens(s)
   let out='',pos=0
   for(let i=0;i<w.length;){
    let best
    for(let j=i,k='';j<Math.min(i+5,w.length);j++){
     if(!w[j].n||j>i&&/[.,?!;:…]$/.test(w[j-1].raw))break
     k+=(j===i?'':' ')+w[j].n
     if(map.has(k))best={j,to:map.get(k)}
    }
    if(!best){i++;continue}
    const end=w[best.j]
    out+=s.slice(pos,w[i].at+w[i].raw.search(/[א-תa-z0-9]/i))+best.to
    pos=end.at+end.raw.replace(/[^א-תa-z0-9\u0591-\u05bd]+$/i,'').length
    i=best.j+1
   }
   return out+s.slice(pos)
  }
 }
 function wer(reference,hypothesis){
  const words=s=>tokens(s).map(x=>x.n).filter(Boolean)
  const a=words(reference),b=words(hypothesis)
  if(!a.length||a.length>500||b.length>650)return null
  let prev=Array.from({length:b.length+1},(_,i)=>[i,0,0,i])
  for(let i=1;i<=a.length;i++){
   const row=[[i,0,i,0]]
   for(let j=1;j<=b.length;j++){
    if(a[i-1]===b[j-1]){row.push(prev[j-1]);continue}
    const opts=[prev[j-1],prev[j],row[j-1]]
    let k=0
    for(let p=1;p<3;p++)if(opts[p][0]<opts[k][0])k=p
    const cell=opts[k].slice()
    cell[0]++;cell[k+1]++
    row.push(cell)
   }
   prev=row
  }
  const [errors,sub,del,ins]=prev.at(-1)
  return {words:a.length,errors,sub,del,ins}
 }
 return {wer,reader,domainRisk,compare,options,validMarks,span,replacement,resample,tokens,merge}
})()
if(typeof module!=='undefined')module.exports=Studio
