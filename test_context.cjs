'use strict'
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')
const C=require('./context.js')

// Synthetic sentences only. Check the public contract including the offsets
// needed by both the web editor and offline scoring tools.
let rows=0
function check(input,expected,options={}){
 const result=C.analyze(input,options)
 rows++
 assert.equal(result.text,expected,input)
 assert.equal(result.changes.length===0,expected===input,input)
 assert.ok(result.flags.every(s=>typeof s==='string'&&s.length>0))
 let last=0
 for(const {start,end,from,to,reason} of result.changes){
  assert.ok(start>=last&&end>start&&end<=input.length)
  assert.equal(input.slice(start,end),from)
  assert.ok(to&&reason&&from!==to)
  last=end
 }
 const applied=result.changes.reduceRight((s,c)=>s.slice(0,c.start)+c.to+s.slice(c.end),input)
 assert.equal(applied,result.text)
 assert.equal(C.analyze(result.text,options).text,result.text,'reapplying changed '+input)
 return result
}
const hold=(s,options)=>check(s,s,options)
const quiet=(s,options)=>assert.deepEqual(hold(s,options).flags,[],s)

// Combining different pronunciations, prefixes and spacing is intentional.
for(const prefix of ['','ו','ב','ול','כש']){
 for(const first of ['יראס','ייראס','איראס']){
  for(const second of ['שמים','שומיים','שומאים']){
   for(const glue of [' ',''])check('אמרו '+prefix+first+glue+second+'!', 'אמרו '+prefix+'יראת שמים!')
  }
 }
}
check('בגן איידן התחתוין','בגן עדן התחתון')
check('גןעדן העליוין','גן עדן העליון')
check('שבישיבת תומכיי טמימין','שבישיבת תומכי תמימים')
check('על תומכיתומימים','על תומכי תמימים')
check('בקינוס השלוכים','בכינוס השלוחים')
check('תפילס שאחריס','תפילת שחרית')
check('בפנימיוס התוירא','בפנימיות התורה')
check('לשיחויסקוידש','לשיחות קודש')
check('עבוידס התפילה לאחר שבס קוידש','עבודת התפילה לאחר שבת קודש')
check('ומעיון במאמרי חסידוס','ומעיון במאמרי חסידות')
check('באגרויס קויידש','באגרות קודש')
check('ספירס האויימר','ספירת העומר')
check('כתבו פאנקלולי','כתבו פ״נ כללי')
check('קראו את הפאן קלולי.','קראו את הפ״נ כללי.')
check('לפנקלאלי', 'לפ״נ כללי',{before:'ניגשו לחתום אצל הרבי'})
check('השלוכים התכנסו', 'השלוחים התכנסו',{after:'לכינוס בחב״ד'})
check('כינוס השולחים של חב"ד','כינוס השלוחים של חב"ד')
check('ישיבת תומכי תומים','ישיבת תומכי תמימים')
check('בישיבת תומכי תומים לומדים','בישיבת תומכי תמימים לומדים')
quiet('הרבי כתב שיש פן כללי לנושא')
quiet('הרבי כתב שיש פן כללי לנושא',{alternative:'הרבי כתב שיש פן כללי לנושא'})
check('בישיבה כל תומים צריך לשנן','בישיבה כל תמים צריך לשנן')
check('בישיבה כל תום אם צריך לשנן','בישיבה כל תמים צריך לשנן')
check('אצל המשפיע התאומים שאל בסוף','אצל המשפיע התמים שאל בסוף')
check('וכשהיה תאומים למד חסידות','וכשהיה תמים למד חסידות')
check('הוא היה תאומים','הוא היה תמים',{after:'שלמד בישיבה'})
check('תומים הגיע לחדר','תמים הגיע לחדר',{before:'המשפיע סיפר כי'})
check('תום אם','תמים',{before:'היה בחור',after:'שלמד בישיבה'})
check('נכתב פאן כללי לרבי', 'נכתב פ״נ כללי לרבי',{before:'לאחר שכתבו'})
assert.ok(hold('פאנקלולי').flags.length)
assert.ok(hold('בישיבה דיברו על תאומים').flags.length)

// A matching word anywhere in another transcript is insufficient.
const base='בישיבה סיפרו על תומים אתמול'
const better='בישיבה סיפרו על תמים אתמול'
const corroborated=check(base,better,{alternative:better})
assert.match(corroborated.changes[0].reason,/נוסח/)
hold(base,{alternative:'תמים אחר למד אתמול בישיבה'})
hold(base,{alternative:'על תמים אתמול וגם על תמים אתמול'})
hold(base,{alternative:'סיפרו על תמים היום'})
const dict=Object.freeze([Object.freeze(['תומים','תמים'])])
assert.match(check(base,better,{dict}).changes[0].reason,/מילון/)
assert.ok(hold(base,{alternative:better,dict:[...dict,['תומים','תאומים']]}).flags.length)
quiet('תומים',{dict})
quiet('מילים אחרות',{dict:[['מילים','משפטים']]})
quiet('הילדים תאומים',{dict:[['תאומים','תמים']],alternative:'הילדים תמים'})

// Further phonetic recovery is gated on a locally aligned second reading.
// These are composed test clauses, never samples taken from a recording.
for(const [input,expected] of [
 ['הצורך בירד שמיים','הצורך ביראת שמים'],
 ['טיפחו ירד שמיים בחינוך','טיפחו יראת שמים בחינוך'],
 ['על מוסדות תום חטא מימים שמענו','על מוסדות תומכי תמימים שמענו'],
 ['דובר על תום חטא מים אתמול','דובר על תומכי תמימים אתמול'],
 ['תום חטא מימים','תומכי תמימים']
]){
 hold(input)
 const candidate=check(input,expected,{alternative:expected})
 assert.match(candidate.changes[0].reason,/נוסח/)
 hold(input,{alternative:'דברים אחרים על יראת שמים ועל תומכי תמימים שייסדו'})
}
check('ירד שמיים','יראת שמים',{alternative:'יראת שמיים'})
check('יכול להיות שתומים אחד ילמד','יכול להיות שתמים אחד ילמד',{alternative:'יכול להיות שתמים אחד ילמד'})
check('כל תום אם לומד','כל תמים לומד',{alternative:'כל תמים לומד'})
hold('צריך ירד שמיים היום',{alternative:'צריך יראת שמים מחר'})
hold('בישיבת תום חטא מימים למדו',{alternative:'שמענו על תומכי תמימים במקום אחר'})
hold('טיפחו ירד שמיים בחינוך',{alternative:'טיפחו. יראת שמים בחינוך'})
hold('ירד שמיים',{alternative:'יראת [הפסקה] שמים'})
quiet('הגיעו תאומים לישיבה',{alternative:'הגיעו תמים לישיבה'})
quiet('כנוס השלוחים')
quiet('שבס - קוידש')

// Keep valid uses even in the same subject area or next to a second error.
for(const s of [
 'אורים ותומים','למדנו בישיבה על האורים והתומים','בישיבה שאל אחד התאומים',
 'המשפיע דיבר אל שני תאומים','כל התאומים בישיבה','אחד התאומים לומד חסידות',
 'האחים התאומים בישיבה','הם תאומים ובאו לשיעור חסידות','מזל תאומים בחסידות',
 'תאומים אחד מהם הגיע לכינוס בישיבה','תאומים זהים אצל המשפיע','ילדים תאומים בישיבה',
 'עד תום אם ירצה ללמוד בישיבה','הוא היה תומים','תאומים','כינוס השולחים',
 'יש פן כללי לדיון','חתמו על מסמך בעל פן כללי','שליחים של הרבי','כינוס השליחים',
 'יראת שמים','יראת שמיים','גן עדן התחתון','גן עדן העליון','כינוס השלוחים',
 'פ״נ כללי','פ"נ כללי','שלוחים','תומכי תמימים','בבית הכנסת קראו בספר תורה',
 'הרבה אנשים כתבו','איך שולחים את המכתב','ולא שינו את זה'
])quiet(s)
check('המשפיע דיבר על אורים ותומים. בישיבה כל תומים למד.',
 'המשפיע דיבר על אורים ותומים. בישיבה כל תמים למד.')

// Never join through markup or turn a neighbouring row into an insertion.
for(const s of [
 '','  ','[יראס שומיים]','[00:02:15] שבס [לא ברור] קוידש','שבס, קוידש',
 'שבס. קוידש','שבס\nקוידש','שבס 2 קוידש','שבס ◇ קוידש','תומכי (טמימים)',
 'שבס לא קוידש','שבס abc קוידש','שבס שָׁם קוידש','שבס123 קוידש','שבס־לא־קוידש',
 '#שבס קוידש','https://example.invalid/שבסקוידש','שבס/קוידש','Xשבסקוידש',
 'שבס ״קוידש״','תום, אם','יראַת שומיים','שבס–קוידש'
])quiet(s)
quiet('הוא היה תומים',{before:'בישיבה.'})
quiet('הוא היה תומים',{after:'. הלכנו לישיבה'})
quiet('שבס',{after:'קוידש'})
quiet('קוידש',{before:'שבס'})
quiet('בדיוק כך',{before:'יראס שמים',after:'שבס קוידש'})
const multi=check(' 🎧 ״שבס קוידש״. כתבו פאנקלולי, ואז יראס שמים! ',
 ' 🎧 ״שבת קודש״. כתבו פ״נ כללי, ואז יראת שמים! ',{before:'אחד שניים שלושה'})
assert.equal(multi.changes.length,3)
assert.equal(multi.changes[0].start,5)
const repeated=check('שבס קוידש. '.repeat(200),'שבת קודש. '.repeat(200))
assert.equal(repeated.changes.length,200)

// A standalone classic script has no require, DOM, network, or site globals.
const sandbox=vm.createContext({})
vm.runInContext(fs.readFileSync(require.resolve('./context.js'),'utf8'),sandbox)
assert.equal(vm.runInContext('Context.analyze("לשבס קוידש").text',sandbox),'לשבת קודש')
console.log('context OK · '+rows+' synthetic rows, offsets, reapplication, browser script')
