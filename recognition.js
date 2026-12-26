// One worker per model. Audio never goes to a model provider.
let recognizer
const modelNames={
 ivrit:'ivrit-ai/whisper-large-v3-turbo-onnx',
 yit:'YiddishTools/yi-whisper-large-v3-turbo-ONNX',
 base:'Xenova/whisper-base',tiny:'Xenova/whisper-tiny'
}
async function initialize(model){
 if(model==='zip'){
  const {loadZip}=await import('./hebrew.mjs?v=12')
  return loadZip(progress=>postMessage({name:'Zipformer',progress}))
 }
 if(!Object.hasOwn(modelNames,model))throw Error('מנוע לא מוכר')
 const {pipeline,env}=await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6/dist/transformers.min.js')
 env.allowLocalModels=false
 env.backends.onnx.wasm.numThreads=1
 env.backends.onnx.wasm.wasmPaths='https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6/dist/'
 const sent=new Map()
 const pipe=await pipeline('automatic-speech-recognition',modelNames[model],{device:'wasm',dtype:model.startsWith('yi')?'q4':'q8',progress_callback:e=>{
  if(e.status!=='progress')return
  const progress=Math.round(e.progress||0)
  if(sent.get(e.file)===progress)return
  sent.set(e.file,progress);postMessage({progress,name:e.file})
 }})
 return async(pcm,lang)=>{
  const language=model==='ivrit'?'he':model.startsWith('yi')?'yi':lang
  const result=await pipe(pcm,{language,task:'transcribe',do_sample:false,max_new_tokens:260,no_repeat_ngram_size:6})
  return result.text.trim()
 }
}
// Validate large cached Whisper weights in 8 MiB blocks only after a parser error.
// Each signature is SHA-256 over the ordered, binary SHA-256 block digests.
const whisperWeights={
 // Xenova/whisper-base 64da57285918e20ea79ea5c88eed7197933abaa8
 base:{
  'decoder_model_merged_quantized.onnx':[53707539,'b9f0d1fda4d69fdc5568b87bd4f6f6ffa66f16c8c2ec64de3dee62c4715fb439'],
  'encoder_model_quantized.onnx':[23200850,'1df9e7e8d58ba3df2b58c6e9aa58df388bb0dfb783937d8f75ff9386fa0b4a99'],
 },
 // Xenova/whisper-tiny 5332fcc35e32a33b86612b9a57a89be7906102b1
 tiny:{
  'decoder_model_merged_quantized.onnx':[30727765,'9596e3d8b01a1afffa7566da8cd21551cd6a9fbd6747285f14524b78daa76351'],
  'encoder_model_quantized.onnx':[10124910,'db11b7c64408d744d5168dae9e5e3536f2522ce5cf157527f360c5fd9f1e6c35'],
 },
 ivrit:{
  'encoder_model_quantized.onnx':[644795356,'d411b5f22a6e1416d587379de17a4bd493920d6b4420ad2ea4adf3e5c0f20f0c'],
  'decoder_model_merged_quantized.onnx':[438115930,'fc743cea0161d89d8567d8f75e8d2715caaa87803eb3b1cd13e862ffa2b54bbc'],
 },
 yit:{
  'encoder_model_q4.onnx':[424924037,'51af0000f8438a88305fb2b249d5cc13097d45f640b3168889a449d58e8916e0'],
  'decoder_model_merged_q4.onnx':[333994430,'08a5577eb12fde13c1951ea06f56277626ad12db2f5be3d12a03812838ff8956'],
 },
}
async function weightMatches(blob,[size,signature]){
 if(blob.size!==size)return false
 const block=8*1024*1024
 const hashes=new Uint8Array(Math.ceil(size/block)*32)
 for(let p=0;p<size;p+=block){
  const bytes=await blob.slice(p,p+block).arrayBuffer()
  hashes.set(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),p/block*32)
 }
 const sum=await crypto.subtle.digest('SHA-256',hashes)
 return Array.from(new Uint8Array(sum),b=>b.toString(16).padStart(2,'0')).join('')===signature
}
async function repairWhisper(model){
 const weights=whisperWeights[model]
 if(!weights||typeof caches==='undefined')return false
 const cache=await caches.open('transformers-cache')
 let repaired=false
 for(const [name,expected] of Object.entries(weights)){
  const url='https://huggingface.co/'+modelNames[model]+'/resolve/main/onnx/'+name
  const stored=await cache.match(url)
  if(!stored)continue
  if(await weightMatches(await stored.blob(),expected))continue
  await cache.delete(url)
  postMessage({stage:'repair'})
  const response=await fetch(url+'?download=true',{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(600000)})
  if(response.status!==200||response.headers.get('content-type')?.includes('text/html'))throw Error('לא התקבל קובץ מודל תקין.')
  const fresh=await response.blob()
  if(!await weightMatches(fresh,expected))throw Error('גודל קובץ המודל או תוכנו אינם תקינים.')
  await cache.put(url,new Response(fresh,{headers:{'content-length':String(fresh.size)}}))
  repaired=true
 }
 return repaired
}
const parseFailure=e=>/protobuf|ERROR_CODE:\s*7\b/i.test(String(e?.message||e))
self.onmessage=async({data:{pcm,model,language,beam,hints,retried}})=>{
 try{
  let energy=0,peak=0
  for(const x of pcm){energy+=x*x;peak=Math.max(peak,Math.abs(x))}
  if(!pcm.length||energy/pcm.length<1e-8||peak<.001){postMessage({text:'[שמע חלש או שקט]'});return}
  if(!recognizer){
   postMessage({stage:'load'})
   try{recognizer=await initialize(model)}
   catch(e){
    if(retried||!parseFailure(e)||!await repairWhisper(model))throw e
    // A rejected WASM initialization stays rejected for the lifetime of this worker.
    postMessage({retry:true,pcm},[pcm.buffer])
    return
   }
  }
  if(peak<.22){const gain=Math.min(12,.65/peak);for(let i=0;i<pcm.length;i++)pcm[i]*=gain}
  postMessage({stage:'decode'})
  const result=await recognizer(pcm,language,beam,hints)
  let text=typeof result==='string'?result:result.text
  if(/(.{4,40}?)\1{3,}/u.test(text))text='[חזרה חשודה לבדיקה] '+text
  postMessage({text,marks:result.marks,weak:result.weak,count:result.count})
 }catch(e){postMessage({error:parseFailure(e)?'לא ניתן לקרוא את קובץ המודל (קוד 7). נסו מנוע אחר.':String(e.message||e).slice(0,180)})}
}
