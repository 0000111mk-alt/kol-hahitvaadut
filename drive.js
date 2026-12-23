// Browser-only Google integration. The app only performs GET on files explicitly returned by the picker.
const DriveInput=(()=>{
 const scope='https://www.googleapis.com/auth/drive.file'
 let token='',until=0,client=null,cfg=null,lib=null,picker=null,generation=0
 const msg=s=>$('gMsg').textContent=s
 const settingsKey='kol:picker:web:v1'
 const forget=()=>{try{localStorage.removeItem(settingsKey);return true}catch{return false}}
 function restore(){
  try{
   const saved=JSON.parse(localStorage.getItem(settingsKey))
   if(!saved||![saved.id,saved.project,saved.key].every(s=>typeof s==='string'&&s.length<250))return
   $('cid').value=saved.id;$('pid').value=saved.project;$('pickerKey').value=saved.key
   $('keepConfig').checked=true
   msg('נטענו פרטי היישום מהמחשב. לחצו על הכנת חיבור ואז התחברו לחשבון Google.')
  }catch{}
 }
 $('keepConfig').onchange=()=>{
  if(!$('keepConfig').checked)msg(forget()?'ההגדרות לא יישמרו אחרי רענון.':'בדקו את הגדרות אחסון האתר בדפדפן.')
  else msg('לחצו על הכנת חיבור לשמירת פרטי היישום במחשב זה.')
 }
 function load(src){
  return new Promise((resolve,reject)=>{
   const s=document.createElement('script');s.src=src;s.onload=resolve;s.onerror=reject
   document.head.append(s)
  })
 }
 function disconnect(){
  ++generation;token='';until=0;client=cfg=null
  if(picker){picker.setVisible(false);picker=null}
  $('gPick').disabled=true;$('pickerKey').value=''
  $('cid').value=$('pid').value='';$('keepConfig').checked=false;$('gSettings').open=true
  msg(forget()?'פרטי החיבור נמחקו מהיישום. ביטול הרשאה קבוע נעשה בחשבון Google.':'לא ניתן היה לאמת את מחיקת ההגדרות. נקו את אחסון האתר בדפדפן.')
 }
 $('gExit').onclick=disconnect
 $('addDrive').onclick=()=>{
  if(batchActive)return
  if(!cfg&&!$('cid').value&&!$('pickerKey').value)restore()
  $('gSettings').open=!cfg
  $('driveDialog').showModal()
 }
 for(const el of ['pickerKey','cid','pid'])$(el).oninput=()=>{$('gPick').disabled=true;token='';client=null;cfg=null;++generation}
 $('gPrepare').onclick=async()=>{
  const id=$('cid').value.trim(),project=$('pid').value.trim(),key=$('pickerKey').value.trim()
  if(!/^\d+-[a-z0-9-]+\.apps\.googleusercontent\.com$/i.test(id)||!/^\d+$/.test(project)||!key||!id.startsWith(project+'-'))return msg('בדקו את מספר הפרויקט, מזהה הלקוח ומפתח הדפדפן. שלושתם צריכים להשתייך לאותו פרויקט.')
  const version=++generation
  msg('טוען את חלון הבחירה של Google…')
  try{
   if(!lib)lib=Promise.all([load('https://accounts.google.com/gsi/client'),load('https://apis.google.com/js/api.js')]).then(()=>new Promise((ok,fail)=>gapi.load('picker',{callback:ok,onerror:fail,timeout:25000,ontimeout:fail})))
   await lib
   if(version!==generation)return
   cfg={id,project,key}
   client=google.accounts.oauth2.initTokenClient({client_id:id,scope,include_granted_scopes:false,
    callback:r=>{
     if(version!==generation)return
     if(r.error||!r.access_token){msg('לא התקבל אישור גישה.');return}
     token=r.access_token;until=Date.now()+Number(r.expires_in||3600)*1000-30000;select()
    },error_callback:()=>msg('ההתחברות לא הושלמה. ודאו שחלונות קופצים מותרים באתר.')})
   let note=''
   if($('keepConfig').checked){
    try{localStorage.setItem(settingsKey,JSON.stringify({id,project,key}));note='פרטי היישום נשמרו בדפדפן. '}
    catch{note='השמירה נכשלה. החיבור זמין בלשונית זו. '}
   }else forget()
   $('gPick').disabled=false;$('gSettings').open=false;msg(note+'כעת אפשר להתחבר ולבחור כמה הקלטות.')
  }catch{lib=null;msg('לא ניתן לטעון את Google. בדקו את החיבור או השתמשו בתיקייה מקומית.')}
 }
 $('gPick').onclick=()=>{if(token&&Date.now()<until)select();else client?.requestAccessToken({prompt:'select_account'})}
 function select(){
  const g=google.picker
  const view=new g.DocsView(g.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false)
  view.setMimeTypes('audio/mpeg,audio/mp3,audio/ogg,audio/opus,application/ogg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,audio/flac,audio/webm')
  const version=generation
  $('driveDialog').close()
  picker=new g.PickerBuilder().addView(view).setDeveloperKey(cfg.key).setAppId(cfg.project).setOAuthToken(token)
   .setOrigin(location.origin).enableFeature(g.Feature.MULTISELECT_ENABLED).setTitle('בחירת הקלטות לאוסף')
   .setCallback(data=>{
    if(version!==generation)return
    if(data.action===g.Action.PICKED){
     const items=(data.docs||[]).filter(d=>/^[a-zA-Z0-9_-]+$/.test(d.id)&&d.mimeType!=='application/vnd.google-apps.folder').map(d=>({id:d.id,name:String(d.name),resource:d.resourceKey||''}))
     LibraryLab.drive(items)
    }
   }).build()
  picker.setVisible(true)
 }
 async function get(r,signal){
  if(!token||Date.now()>=until)throw Error('נדרשת התחברות ל־Google Drive. התחברו שוב ולחצו על התחלה.')
  if(!/^[\w-]+$/.test(r.driveId))throw Error('מזהה קובץ לא תקין.')
  const headers={Authorization:'Bearer '+token}
  if(r.resource&&/^[\w-]+$/.test(r.resource))headers['X-Goog-Drive-Resource-Keys']=r.driveId+'/'+r.resource
  const res=await fetch('https://www.googleapis.com/drive/v3/files/'+r.driveId+'?alt=media&supportsAllDrives=true',{method:'GET',headers,signal,cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'})
  if(res.status===401){token='';throw Error('האישור פג. התחברו שוב ל־Google Drive.')}
  if(!res.ok)throw Error('הקובץ לא זמין לקריאה ב־Drive ('+res.status+'). בחרו אותו מחדש.')
  const blob=await res.blob()
  return new File([blob],r.name,{type:blob.type})
 }
 return {get}
})()
