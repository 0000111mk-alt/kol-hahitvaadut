// Only pass an ID to Google Picker. Pasting a URL never authorizes a download.
const DriveSelection=(()=>{
 function parseLink(value){
  try{
   const u=new URL(value.trim())
   if(u.origin!=='https://drive.google.com'||u.username||u.password)return null
   const folder=u.pathname.match(/^\/(?:drive\/)?(?:u\/\d+\/)?folders\/([\w-]+)(?:\/|$)/)
   const file=u.pathname.match(/^\/file\/(?:u\/\d+\/)?d\/([\w-]+)(?:\/|$)/)
   const id=folder?.[1]||file?.[1]||(u.pathname==='/open'&&u.searchParams.get('id'))
   if(!id||!/^[-\w]+$/.test(id))return null
   const resource=u.searchParams.get('resourcekey')||''
   return {id,folder:!!folder,resource:/^[-\w]+$/.test(resource)?resource:''}
  }catch{return null}
 }
 function view(g,mode,link){
  const v=new g.DocsView(g.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false)
  if(mode==='shared')v.setOwnedByMe(false)
  if(mode==='drives')v.setEnableDrives(true)
  if(mode==='link'){
   if(link.folder)v.setParent(link.id)
   else v.setFileIds(link.id)
  }
  return v
 }
 function selected(docs,link){
  const result=[]
  for(const d of docs){
   if(!d?.id||!/^[-\w]+$/.test(d.id)||!d.name)continue
   const mime=String(d.mimeType||'').toLowerCase(),name=String(d.name)
   if(mime.startsWith('application/vnd.google-apps.'))continue
   if(!mime.startsWith('audio/')&&mime!=='application/ogg'&&!/\.(?:ogg|oga|opus|mp3|wav|wave|m4a|m4b|aac|flac|webm|mp4|3gp|amr|wma)$/i.test(name))continue
   const fallback=link&&!link.folder&&link.id===d.id?link.resource:''
   result.push({id:d.id,name,resource:d.resourceKey||fallback})
  }
  return result
 }
 return {parseLink,view,selected}
})()
if(typeof module!=='undefined')module.exports=DriveSelection

// Browser-only Google integration. The app only performs GET on files explicitly returned by the picker.
const DriveInput=typeof document==='undefined'?null:(()=>{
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
  ++generation;token='';until=0;client=cfg=null;address.value=''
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
 const source=$('gSource'),address=$('gAddress')
 source.onchange=()=>{
  $('gAddressLabel').hidden=source.value!=='link'
  if(source.value!=='link')address.value=''
 }
 $('gPick').onclick=()=>{
  if(source.value==='link'&&!DriveSelection.parseLink(address.value))return msg('הדביקו קישור Google Drive לקובץ או לתיקייה. קישור לתיקייה צריך לכלול folders.')
  if(token&&Date.now()<until)select()
  else client?.requestAccessToken({prompt:'select_account'})
 }
 function select(){
  const g=google.picker,mode=source.value,link=mode==='link'?DriveSelection.parseLink(address.value):null
  const version=generation
  const retry=s=>{if(!$('driveDialog').open)$('driveDialog').showModal();msg(s)}
  try{
   const view=DriveSelection.view(g,mode,link)
   const title={all:'בחירת הקלטות לאוסף',shared:'שותפו איתי',drives:'אחסון שיתופי',link:'בחירה מקישור'}[mode]
   $('driveDialog').close()
   picker=new g.PickerBuilder().addView(view).setDeveloperKey(cfg.key).setAppId(cfg.project).setOAuthToken(token)
    .setOrigin(location.origin).setLocale('iw').enableFeature(g.Feature.MULTISELECT_ENABLED).setTitle(title)
    .setCallback(data=>{
     if(version!==generation)return
     if(data.action===g.Action.CANCEL)return retry('אפשר לבחור מקום אחר לחיפוש ולפתוח שוב את חלון הבחירה.')
     if(data.action!==g.Action.PICKED)return
     const docs=data.docs||[],items=DriveSelection.selected(docs,link)
     if(!items.length)return retry('לא נבחרה הקלטה מתאימה. פתחו את התיקייה או את יעד הקיצור ובחרו את קובצי השמע עצמם.')
     address.value=''
     if(mode==='link'){source.value='all';source.onchange()}
     LibraryLab.drive(items,docs.length-items.length)
    }).build()
   picker.setVisible(true)
  }catch{retry('לא ניתן לפתוח תצוגה זו. נסו לבחור ״כל הקבצים״ ופתחו שוב את חלון הבחירה.')}
 }
 async function get(r,signal){
  if(!/^[\w-]+$/.test(r.driveId))throw Error('מזהה קובץ לא תקין.')
  const url='https://www.googleapis.com/drive/v3/files/'+r.driveId+'?supportsAllDrives=true&'
  async function request(query,range){
   if(!token||Date.now()>=until)throw Error('נדרשת התחברות ל־Google Drive. התחברו שוב ולחצו על התחלה.')
   const headers={Authorization:'Bearer '+token}
   if(range)headers.Range=range
   if(r.resource&&/^[\w-]+$/.test(r.resource))headers['X-Goog-Drive-Resource-Keys']=r.driveId+'/'+r.resource
   const res=await fetch(url+query,{method:'GET',headers,signal,cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'})
   if(res.status===401){token='';throw Error('האישור פג. התחברו שוב ל־Google Drive.')}
   if(res.status===403)throw Error('Google מנעה את הקריאה. בדקו את הרשאת ההורדה ואת החשבון.')
   if(res.status===404)throw Error('הקובץ לא נמצא או שהגישה חסרה. בחרו אותו שוב דרך ״שותפו איתי״ או דרך הקישור.')
   if(!res.ok)throw Error('הקובץ לא זמין לקריאה ב־Drive ('+res.status+'). נסו להמשיך מאוחר יותר.')
   return res
  }
  const meta=await (await request('fields=size,modifiedTime,md5Checksum')).json()
  const size=Number(meta.size),version=meta.md5Checksum||meta.modifiedTime
  if(!Number.isSafeInteger(size)||size<=0)throw Error('גודל הקובץ אינו זמין. בחרו קובץ שמע מקורי.')
  if(r.rows.length&&r.version&&r.version!==version)throw Error('קובץ המקור השתנה. גבו את העבודה ואפסו את הרשומה לפני תמלול מחדש.')
  r.version=version
  if(size<=AudioFlow.small){
   const blob=await (await request('alt=media')).blob()
   if(blob.size!==size)throw Error('ההורדה לא הושלמה. נסו שוב.')
   return new File([blob],r.name,{type:blob.type,lastModified:Date.parse(meta.modifiedTime)||0})
  }
  // A server ignoring Range must never trigger an accidental multi-GB download.
  const read=AudioFlow.ranged(size,async(start,end)=>{
   const response=await request('alt=media','bytes='+start+'-'+(end-1))
   const cr=response.headers.get('Content-Range')
   if(response.status!==206||(cr&&cr!=='bytes '+start+'-'+(end-1)+'/'+size)){
    await response.body?.cancel()
    throw Error('דרייב לא אישר קריאה חלקית. אפשר לבחור קובץ מקומי מהמחשב.')
   }
   return new Uint8Array(await response.arrayBuffer())
  })
  return {name:r.name,size,read,lastModified:Date.parse(meta.modifiedTime)||0}
 }
 return {get}
})()
