// Pure local text operations. A suggestion never changes the original.
const Engine=(()=>{
const norm=s=>s.normalize('NFKD').replace(/[\u0591-\u05c7\u200e\u200f\u202a-\u202e]/g,'').replace(/[^א-תa-z0-9]/gi,'').toLowerCase()
const key=s=>norm(s).replace(/[םןךףץ]/g,x=>'מנכפצ'['םןךףץ'.indexOf(x)]).replace(/[אהויוע]/g,'').replace(/[תש]/g,'ס').replace(/ח/g,'כ').replace(/ט/g,'ת').replace(/(.)\1+/g,'$1')
function dist(a,b){
 let r=Array.from({length:b.length+1},(_,i)=>i)
 for(let i=0;i<a.length;i++){
  let q=[i+1]
  for(let j=0;j<b.length;j++)q.push(Math.min(q[j]+1,r[j+1]+1,r[j]+(a[i]===b[j]?0:1)))
  r=q
 }
 return r[b.length]
}
const seeds=[
 ['יחידס','יחידות'],['יחידוס','יחידות'],['לשחרס','לשחרית'],['שחריס','שחרית'],['תפילס שחריס','תפילת שחרית'],['התמיר הכי גדול','התמיהה הכי גדולה'],['התמיה הכי גדולה','התמיהה הכי גדולה'],['פשוס השבוע','פרשת השבוע'],['פרשס השבוע','פרשת השבוע'],['פארשאס השבוע','פרשת השבוע'],['פשוט שבוע','פרשת השבוע'],
 ['ספירה זועימר','ספירת העומר'],['ספירה זוהים','ספירת העומר'],['ספירה זוהימה','ספירת העומר'],['ספירס העומר','ספירת העומר'],
 ['ספירס האוימר','ספירת העומר'],['מתן תוירה','מתן תורה'],['ראש חוידש','ראש חודש'],['שבת קוידש','שבת קודש'],
 ['שיחעס קוידש','שיחות קודש'],['שיחס קוידש','שיחות קודש'],['תורת מנאחם','תורת מנחם'],['תורס מנחם','תורת מנחם'],
 ['מאמר חסידס','מאמר חסידות'],['דיבר המאסחיל','דיבור המתחיל'],['דער רעבע','דער רבי'],
 ['פארבריינגן','פארברענגען'],['פארבריינגען','פארברענגען'],['משיח צדקינו','משיח צדקנו'],['אהבס השם','אהבת השם'],
 ['אהבס התוירה','אהבת התורה'],['לימוד התוירה','לימוד התורה'],['תומכי תמימים לובאוויטש','תומכי תמימים ליובאוויטש'],
 ['אויס יויס','אותיות'],['פנימיוס','פנימיות'],['חיצוניוס','חיצוניות'],['ביטול במציאוס','ביטול במציאות'],
 ['עבודס השם','עבודת השם'],['נשיא דורינו','נשיא דורנו'],['קבולס עול','קבלת עול'],['מסירס נפש','מסירות נפש'],
 ['אחדוס ישראל','אחדות ישראל'],['דירה בתחתוינים','דירה בתחתונים'],['תפיסס מקום','תפיסת מקום'],
 ['מוחין ומידויס','מוחין ומידות'],['נשומע','נשמה'],['בגשמיוס','בגשמיות'],['ברוחניוס','ברוחניות'],
 ['אזוי ווי','אַזוי ווי'],['מען דארף','מען דאַרף'],['ווס איז','וואָס איז'],['איין סויף','אין סוף'],
 ['חסידס','חסידות'],['היתוועדוס','התוועדות'],['התוועדוס','התוועדות'],['פברנגן','פארברענגען'],['זול שוין זיין','זאָל שוין זײַן'],['דוס הייסט','דאָס הייסט'],['תוסעיסט','דאָס הייסט'],['דעם רבין','דעם רבי׳ן'],['שיחס','שיחות'],['קמוס ואיכוס','כמות ואיכות'],['פייסקין בבראכה','פותחין בברכה'],['ליקוטי סיכס','לקוטי שיחות'],['אלוקוס בפשיטס','אלקות בפשיטות'],['מאמרי חסידס','מאמרי חסידות'],['איגרוס קוידש','אגרות קודש'],['תאירא','תורה'],['לקוטי תוירה','לקוטי תורה'],['היוי יום','היום יום'],['התבוננוס','התבוננות'],['שבס מברכים','שבת מברכים'],['התקשרוס','התקשרות'],['פנימיוס התוירה','פנימיות התורה'],['רבויסינו נשיאינו','רבותינו נשיאינו'],['תיכף ומיאד','תיכף ומיד'],['חיטס','חת״ת'],['עבודס התפילה','עבודת התפילה'],['אהבס ישראל','אהבת ישראל'],['גאולו','גאולה'],['שיעורי חיטס','שיעורי חת״ת']
]
function suggest(s,custom=[]){
 const w=[...s.matchAll(/\S+/g)],results=[],dict=[...custom,...seeds].map(([a,b],i)=>({a:norm(a),b,k:key(a),n:a.split(/\s+/).length,user:i<custom.length}))
 for(let i=0;i<w.length;i++)for(let n=1;n<=Math.min(5,w.length-i);n++){
  const first=w[i],last=w[i+n-1],raw=s.slice(first.index,last.index+last[0].length)
  const m=raw.match(/^([^א-תa-z0-9]*)(.*?)([^א-תa-z0-9\u0591-\u05bd]*)$/is)
  if(!m||!m[2]||/[\[\]\n]/.test(raw))continue
  let a=norm(m[2]),k=key(a)
  if(!a||a.length>65)continue
  for(const d of dict){
   if(d.b===m[2]||Math.abs(n-d.n)>1)continue
   let exact=d.a===a
   if(!exact&&(k.length<5||Math.abs(k.length-d.k.length)>1||k[0]!==d.k[0]||dist(k,d.k)>(k.length>=8?1:0)||norm(d.b)===a))continue
   results.push({from:m[2],to:d.b,start:first.index+m[1].length,exact,user:d.user})
  }
 }
 const used=[]
 for(let r of results.sort((a,b)=>b.exact-a.exact||b.user-a.user||b.from.length-a.from.length)){
  if(!used.some(x=>x.start<r.start+r.from.length&&r.start<x.start+x.from.length))used.push(r)
 }
 return used.sort((a,b)=>a.start-b.start)
}
const stamp=t=>[Math.floor(t/3600),Math.floor(t/60)%60,Math.floor(t)%60].map(x=>String(x).padStart(2,'0')).join(':')
function parse(s){
 let rows=[],r
 for(let line of s.replace(/\r/g,'').split('\n')){
  let m=line.trim().match(/^\[(\d{1,3}):(\d\d):(\d\d)(?:[–-]\d+:\d\d:\d\d)?\]\s*(.*)$/)
  if(m){
   const t=3600*(+m[1])+60*(+m[2])+(+m[3])
   if(+m[2]>59||+m[3]>59||r&&t<r.t)throw Error('חותמות הזמן אינן תקינות או אינן בסדר עולה.')
   const a=m[4].trim()
   r={t,a};rows.push(r)
  }else if(r&&line.trim())r.a+='\n'+line.trim()
 }
 if(!rows.length)throw Error('דרוש תמליל עם זמן בתחילת כל קטע, לדוגמה [00:01:23] ואחריו טקסט.')
 return rows
}
// Align segments by start time.
function align(rows,other){
 if(rows.length===other.length&&rows.every((r,i)=>r.t===other[i].t))return other.map(r=>r.a)
 const groups=rows.map(()=>[])
 let i=0
 for(let n=0;n<other.length;n++){
  let r=other[n],t=r.t
  while(i+1<rows.length&&rows[i+1].t<=t)i++
  groups[i].push(r.a)
 }
 return groups.map(x=>x.join(' '))
}
function sources(s,lines){
 const words=s.split(/\s+/).map(norm).filter(Boolean),keys=new Set()
 for(let i=0;i<words.length-2;i++){let k=words.slice(i,i+3).join(' ');if(k.length>=10)keys.add(k)}
 if(!keys.size)return []
 return lines.map(([raw,v])=>[raw,[...keys].filter(k=>v.includes(' '+k+' ')).length]).filter(x=>x[1]).sort((a,b)=>b[1]-a[1]).slice(0,3)
}
return {key,dist,stamp,norm,suggest,parse,align,seeds,sources}
})()
if(typeof module!=='undefined')module.exports=Engine
