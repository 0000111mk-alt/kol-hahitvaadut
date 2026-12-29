'use strict'
// Local, reversible proposals. Read the unedited row and its neighbours once.
// Every offset is a UTF-16 offset into the *original* row, never a neighbour.
const Context=(()=>{
 const plain=s=>s.replace(/[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7"״׳'’]/gu,'')
 const compact=s=>plain(s).replace(/[םןךףץ]/g,c=>'מנכפצ'['םןךףץ'.indexOf(c)])
 const prefix=/^(?:ו?ש?[בהכלמ]?|וכש|כש|וה|שה|מה)$/u
 // A phrase can contain fused or split words. Expand known pronunciation
 // changes per component once, instead of fuzzy matching every input word.
 const variants={
  'תומכי':'תומכיי טומכי תוימכי תומחי תומחיי',
  'תמימים':'תמימין טמימים תומימים תמימם תמימיים טמימין תומימין',
  'עדן':'אדן עידן איידן עיידן עידען איידען עדען',
  'התחתון':'התחתוין התחתויין התחתאון התחתען הטחתון התחתאן',
  'העליון':'העליאון העליוין העליוען',
  'יראת':'יראס ייראס ייראת יירוס יירעס יראעס איראס',
  'שמים':'שמיים שומיים שומאים שומאיים שמאיים שומאימ שומוים',
  'השלוחים':'השלוכים השולוחים השלוחין השלווחים',
  'כינוס':'כנוס קינוס',
  'פ״נ':'פאן פען',
  'כללי':'קלולי כלולי קללי קלאלי כלאלי',
  'תורה':'תוירה תוירא טוירה טוירא תוירע תוירו',
  'התורה':'התוירה התוירא התוירע הטוירה',
  'תורת':'תורס תוירס תוירת תוירעס',
  'חסידות':'חסידס חסידוס חסידעוס חסידעס',
  'החסידות':'החסידס החסידוס החסידעוס החסידעס',
  'שיחות':'שיחס שיחוס שיחויס סיכס',
  'השיחות':'השיחס השיחוס השיחויס',
  'אגרות':'איגרוס אגרוס איגרויס אגרויס',
  'קודש':'קוידש קויידש קוידעש',
  'שבת':'שבס שאבס שבוס',
  'שחרית':'שחריס שאחריס שאחרית',
  'תפילת':'תפילס תפילאס תפילעס',
  'עבודת':'עבודס אבוידס עבוידס עבויידס אביידס אווידס',
  'קבלת':'קבלס קבולס קאבאלס',
  'מלכות':'מלכוס מאלכוס',
  'ישראל':'ישרואל ישראיל',
  'שמחת':'שמחהס שמחס סימחס שימחס',
  'אהבת':'אהבס אהוואס אהווס',
  'מסירות':'מסירס מסירוס מעסירעס',
  'אחדות':'אחדוס אחדעס',
  'פנימיות':'פנימיוס פנימיעס',
  'העומר':'האוימר העוימר האויימר העויימר',
  'ספירת':'ספירס ספיראס',
  'חודש':'חוידש חויידש',
  'השבוע':'השבוא השבויע השבואה',
  'פרשת':'פרשס פארשאס פארשס פרשעס'
 }
 const phrases=new Map()
 function add(to,kind='phrase',forms=variants){
  const parts=to.split(' ')
  function expand(i,key){
   if(i===parts.length){
    if(!phrases.has(key))phrases.set(key,{to,kind})
    return
   }
   const word=parts[i]
   for(const v of [word,...(forms[word]||'').split(' ').filter(Boolean)])expand(i+1,key+compact(v))
  }
  expand(0,'')
 }
 for(const phrase of [
  'תומכי תמימים','גן עדן התחתון','גן עדן העליון','יראת שמים','כינוס השלוחים',
  'תורת החסידות','לימוד חסידות','מאמר חסידות','מאמרי חסידות','תורת ישראל',
  'אהבת ישראל','אחדות ישראל','אהבת התורה','לימוד התורה','פנימיות התורה',
  'שמחת תורה','מתן תורה','ספר תורה','לקוטי תורה','לקוטי שיחות','שיחות קודש',
  'ספר השיחות','אגרות קודש','שבת קודש','תפילת שחרית','עבודת התפילה',
  'עבודת השם','קבלת עול','עול מלכות שמים','מסירות נפש','ראש חודש',
  'פרשת השבוע','ספירת העומר','שבת מברכים'
 ])add(phrase)
 add('פ״נ כללי','note')
 // Some words are legitimate Hebrew in their own right. Require separate
 // evidence in addition to the pronunciation, including for personal pairs.
 add('תמים','student',{תמים:'תומים תאומים טומים תומאם'})
 add('תומכי תמימים','school',{תומכי:variants['תומכי'],תמימים:'תומים תאומים תמים'})
 add('שלוחים','emissaries',{שלוחים:'שלוכים שולוחים שלווחים'})
 add('כינוס השלוחים','gathering',{כינוס:variants['כינוס'],השלוחים:'השולחים'})
 // More distorted forms are never accepted from sound alone. After
 // folding common consonant substitutions, allow one lost/extra consonant
 // only on longer terms. Exact local evidence in the second reading is mandatory.
 const sound=s=>s.replace(/[ אהוי]/gu,'').replace(/ח/g,'כ').replace(/[טד]/g,'ת')
 const secondary=new Map()
 for(const to of ['תומכי תמימים','יראת שמים','גן עדן התחתון','גן עדן העליון','כינוס השלוחים']){
  const key=sound(compact(to))
  secondary.set(key,to)
  if(key.length>=7)for(let i=1;i<key.length-1;i++)secondary.set(key.slice(0,i)+key.slice(i+1),to)
 }
 function phonetic(key){
  if(key.length<7||!/^(?:ו?ש?[בהכלמ]?|וכש|כש|מה)?[תיגכ]/u.test(key))return
  for(let n=0;n<=Math.min(3,key.length-7);n++){
   const p=key.slice(0,n)
   if(!/[תיגכ]/u.test(key[n])||!prefix.test(p))continue
   const k=sound(key.slice(n))
   if(k.length>10)continue
   let to=secondary.get(k)
   if(!to&&k.length>=8)for(let i=1;i<k.length-1;i++){
    const candidate=secondary.get(k.slice(0,i)+k.slice(i+1))
    if(candidate&&sound(compact(candidate)).length===k.length-1){to=candidate;break}
   }
   if(to&&to[0]===key[n]&&compact(to).at(-1)===key.at(-1))return {p,to:p+to,kind:'secondary'}
  }
 }
 const maxLength=Math.max(...Array.from(phrases.keys(),x=>x.length))+3
 function tokens(s){
  const list=[]
  let end=0,clause=0
  // Include foreign words and editorial marks as barriers. Never repair
  // across a number, an uncertainty marker, a line break or a quotation.
  for(const m of s.matchAll(/\[[^\]\n]*(?:\]|(?=\n)|$)|[\p{L}\p{N}\p{M}_]+(?:["״׳'’][\p{L}\p{N}\p{M}_]+)*/gu)){
   const raw=m[0],start=m.index,gap=s.slice(end,start)
   end=start+raw.length
   const join=/^(?:[ \t\u00a0]+|[־-])$/u.test(gap)
   if(!join&&/[^ \t\u00a0־,"״׳'’“”()–-]/u.test(gap))clause++
   if(!/^[א-ת"״׳'’]+$/u.test(raw)||/[\/#@<>]/.test(s[start-1]||'')||/[\/@<>]/.test(s[end]||'')){
    clause++
    continue
   }
   list.push({start,end,n:plain(raw),key:compact(raw),clause,join})
  }
  return list
 }
 const cue=values=>new RegExp('^(?:ו?ש?[בכלמה]?|כש|מה)(?:'+values+')$','u')
 const school=cue('ישיבה|ישיבת|ישיבות|משפיע|משפיעים|משגיח|בחור|בחורים|תלמיד|תלמידי|תומכי|תמימים|תמים')
 const chabad=cue('חבד|ליובאוויטש|לובאוויטש|התוועדות|התוועדוס|רבי|חסידות|חסידס|יחידות|פארברענגען|חסידים|אדמור|שלוחים|שליחות|מבצעים')
 const twins=cue('אורים|אורין|מזל|זהים|זהות|זהה|נולדו|נולד|נולדים|לידה|אחים|אחיו|זוג|שני|שניים|שתיים|ילדים|בנים|מגדלי|מגדלים|נכדים|תאומי|תאומות|תאומו|תאומיו|שניהם|שניכם|הם|אלה|אלו|אותם|לשניהם|למדו|לומדים|שנולדו|באו|הגיעו|היו|נכנסו|שאלו|אמרו|ילמדו|הולכים|מתפללים|צריכים|רצו')
 const singularLeft=cue('כל|בתור|בחור|אותו|הוא|הייתי|היה|נהיה|אחד|כשהיה|ממש|שהייתי')
 const singularRight=cue('אחד|צעיר|בודד|יחיד|למד|לומד|צריך|היה|נכנס|הגיע|שאל|רצה|אמר|ענה|סיפר|התפלל|נסע|כתב|הלך|הולך|עומד|הוא')
 const note=cue('נתן|נתנו|קרא|קראו|קראנו|קריאת|מסר|מסרו|מסירת|חתם|חתמו|חתימה|כתב|כתבו|כתבנו|כתיבת|הגיש|הגישו|הגשת|הכניס|הכניסו|הכנסת|אוהל|ציון|פדיון')
 const gathering=cue('כינוס|כנוס|קינוס|ועידת|ועידה|כנס|מפגש|התכנסות|שליחות|שליח|שלוחי|שליחי')
 const evidence=s=>plain(s).trim().replace(/[ \t־-]+/gu,' ')
 // A secondary transcript only counts at a unique position between the
 // same neighbours. A distant occurrence of the target isn't corroboration.
 function confirms(words,left,right,to,whole){
  if(!words.length)return false
  const target=evidence(to).split(' ')
  const complete=whole&&target.length>1&&words.length===target.length
  if(!complete&&Math.max(left.length,right.length)<3&&left.length+right.length<5)return false
  let hits=0
  for(let i=0;i<=words.length-target.length;i++){
   if(words[i].n!==target[0]||left!==(words[i-1]?.n||'')||right!==(words[i+target.length]?.n||''))continue
   if(left&&words[i-1].clause!==words[i].clause||right&&words[i+target.length].clause!==words[i].clause)continue
   if(target.every((v,k)=>(words[i+k].n===v||v==='שמים'&&words[i+k].n==='שמיים')&&
    words[i+k].clause===words[i].clause&&(!k||words[i+k].join)))hits++
  }
  return hits===1
 }
 function lookup(key){
  for(let n=0;n<=Math.min(3,key.length-4);n++){
   const p=key.slice(0,n)
   if(!prefix.test(p))continue
   const hit=phrases.get(key.slice(n))
   if(hit)return {...hit,p,to:p+hit.to}
  }
 }
 function analyze(text,{before='',after='',dict=[],alternative=''}={}){
  text=String(text??'')
  const changes=[],flags=new Set()
  if(typeof alternative!=='string'||alternative===text)alternative=''
  const start=String(before||'').slice(-300)+' ',limit=start.length+text.length
  const source=start+text+' '+String(after||'').slice(0,300)
  const words=tokens(source)
  let other
  const choices=new Map()
  function check(i,j,{to,kind,p},from){
   const first=words[i],last=words[j]
   if(from.replace(/[ \t\u00a0־-]+/gu,' ').replace(/"/g,'״')===to)return
   if(kind==='student'&&!/^(?:תומים|טומים|תאומים|תום[ \t]+אם)$/u.test(from.slice(p.length)))return
   if(/^(?:(?:יראת|עול מלכות) שמיים|כנוס השלוחים)$/u.test(evidence(from.slice(p.length))))return
   if(kind!=='note'&&/["״׳'’]/u.test(from))return
   const left=[],right=[]
   for(let k=i-1;k>=0&&k>=i-7&&words[k].clause===first.clause;k--)left.push(words[k].n)
   for(let k=j+1;k<words.length&&k<=j+7&&words[k].clause===last.clause;k++)right.push(words[k].n)
   const around=[...left,...right],near=r=>around.some(x=>r.test(x))
   const domain=near(school)||near(chabad)
   const term=evidence(from)
   if(!choices.has(term)){
    // A large personal dictionary needn't be rebuilt for every clip.
    // Query only a matched phrase. Discard disagreements rather than
    // giving whichever pair arrived first an arbitrary extra vote.
    let value
    if(Array.isArray(dict))for(const pair of dict){
     if(!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string'||typeof pair[1]!=='string')continue
     if(pair[0].trimStart()[0]!==term[0]||evidence(pair[0])!==term)continue
     const entry=evidence(pair[1])
     if(value!==undefined&&value!==entry){value=null;break}
     value=entry
    }
    choices.set(term,value)
   }
   const choice=choices.get(term)
   if(choice!==undefined&&choice!==evidence(to)){
    flags.add('הצעת ההקשר שונה מהמילון. כדאי לבדוק את הנוסח.')
    return
   }
   const hasLeft=words[i-1]?.start>=start.length,hasRight=words[j+1]?.end<=limit
   const agree=alternative&&confirms(other??=tokens(String(alternative).slice(0,4000)),
    hasLeft?left[0]||'':'',hasRight?right[0]||'':'',to,!hasLeft&&!hasRight)
   const support=agree||choice!==undefined
   let reason='צירוף מילים מוכר בהגייה דומה'
   if(kind==='secondary'){
    if(!agree){
     if(domain&&other?.some(w=>w.n===to.split(' ')[0]))flags.add('כדאי להשוות בהאזנה את הצירוף ״'+to+'״ לנוסח הנוסף.')
     return
    }
    reason='רצף עיצורים קרוב באותו מקום בקטע'
   }
   if(kind==='student'||kind==='school'){
    const blocked=kind==='student'&&left.slice(0,3).concat(right.slice(0,3)).some(v=>twins.test(v))
    if(blocked||left[0]==='עד'||left[0]==='אחד'&&p.endsWith('ה'))return
    if(kind==='school'&&from.includes('תאומים')&&!agree)return
    if(from.includes('תאומים')&&(
     p.endsWith('ה')&&/^(?:כל|אחד|משני|שני|של|בין|אצל|מבין)$/u.test(left[0])||
     right[0]==='אחד'&&/^(?:מהם|מהן|מן|מכל|ו|ושני|שני)$/u.test(right[1])
    ))return
    const singular=singularLeft.test(left[0])||singularRight.test(right[0])
    if(!(domain&&(kind==='school'||singular||support)||agree&&(singular||hasLeft&&hasRight))){
     if(domain||agree)flags.add('כדאי לבדוק בהאזנה אם הכוונה לתלמיד ישיבה.')
     return
    }
    reason=kind==='school'?'שם הישיבה וההקשר הסמוך':singular?'לשון יחיד בהקשר של תלמיד ישיבה':'התאמה של המונח למילים הסמוכות'
   }
   if(kind==='note'){
    const common=/^פא?ן[ \t]+כללי$/u.test(from.slice(p.length))
    if(/^פן[ \t]+כללי$/u.test(from.slice(p.length))&&!support)return
    if(common?!(near(note)&&(near(chabad)||support)):!(domain||near(note)||support)){
     if(!common||near(chabad))flags.add('כדאי לבדוק בהאזנה אם מדובר בפ״נ כללי.')
     return
    }
    reason='הגיית פ״נ כללי וההקשר הסמוך'
   }
   if(kind==='emissaries'||kind==='gathering'){
    if(!(near(chabad)||near(gathering)||agree)){
     if(kind==='emissaries'&&domain)flags.add('כדאי לבדוק בהאזנה אם הכוונה לשלוחים.')
     return
    }
    reason='הגייה דומה בהקשר של שליחות'
   }
   if(agree)reason+=' · גם בנוסח הנוסף'
   if(choice!==undefined)reason+=' · גם במילון'
   return {from,to,start:first.start-start.length,end:last.end-start.length,reason}
  }
  for(let i=0;i<words.length;i++){
   const first=words[i]
   if(first.key.length<2)continue
   if(first.start<start.length||first.end>limit)continue
   let key='',best,possible
   for(let j=i;j<Math.min(i+5,words.length);j++){
    const w=words[j]
    if(w.end>limit||w.clause!==first.clause||j>i&&!w.join)break
    if(/^(?:לא|אל|בלי|אין|אינו|איננו|אף|ניט|נישט)$/u.test(w.n))break
    key+=w.key
    if(key.length>maxLength)break
    const hit=lookup(key)
    if(hit)best={j,hit}
    else if(alternative&&!best&&j>i&&w.key.length>1){
     const candidate=phonetic(key)
     if(candidate)possible={j,hit:candidate}
    }
   }
   if(!best&&!possible)continue
   const {j,hit}=best||possible
   const change=check(i,j,hit,source.slice(first.start,words[j].end))
   if(change)changes.push(change)
   if(best||change)i=j
  }
  let pos=0,out=''
  for(const change of changes){
   out+=text.slice(pos,change.start)+change.to
   pos=change.end
  }
  return {text:out+text.slice(pos),changes,flags:[...flags]}
 }
 return {analyze}
})()
if(typeof module!=='undefined')module.exports=Context
