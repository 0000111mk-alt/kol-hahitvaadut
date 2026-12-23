// One worker per model. Audio never goes to a model provider.
let recognizer
const modelNames={
 ivrit:'ivrit-ai/whisper-large-v3-turbo-onnx',
 yit:'YiddishTools/yi-whisper-large-v3-turbo-ONNX',
 base:'Xenova/whisper-base',tiny:'Xenova/whisper-tiny'
}
async function initialize(model){
 if(model==='zip'){
  const {loadZip}=await import('./hebrew.mjs?v=6')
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
self.onmessage=async({data:{pcm,model,language}})=>{
 try{
  let energy=0,peak=0
  for(const x of pcm){energy+=x*x;peak=Math.max(peak,Math.abs(x))}
  if(!pcm.length||energy/pcm.length<1e-8||peak<.001){postMessage({text:'[שמע חלש או שקט]'});return}
  if(peak<.22){const gain=Math.min(12,.65/peak);for(let i=0;i<pcm.length;i++)pcm[i]*=gain}
  if(!recognizer){postMessage({stage:'load'});recognizer=await initialize(model)}
  postMessage({stage:'decode'})
  let text=await recognizer(pcm,language)
  if(/(.{4,40}?)\1{3,}/u.test(text))text='[חזרה חשודה לבדיקה] '+text
  postMessage({text})
 }catch(e){postMessage({error:String(e.message||e).slice(0,180)})}
}
