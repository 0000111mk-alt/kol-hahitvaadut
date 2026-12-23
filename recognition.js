// Loaded only on an explicit local transcription request.
let recognizer
self.onmessage=async({data:{pcm,model,language}})=>{
 try{
  let energy=0
  for(const x of pcm)energy+=x*x
  if(!pcm.length||energy/pcm.length<0.0000003){postMessage({text:'[שמע חלש או שקט]' });return}
  if(!recognizer){
   const {pipeline,env}=await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6/dist/transformers.min.js')
   env.allowLocalModels=false
   env.backends.onnx.wasm.numThreads=1
   env.backends.onnx.wasm.wasmPaths='https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6/dist/'
   recognizer=await pipeline('automatic-speech-recognition',model==='ivrit'?'ivrit-ai/whisper-large-v3-turbo-onnx':'Xenova/whisper-'+model,{device:'wasm',dtype:'q8',progress_callback:e=>{
    if(e.status==='progress')postMessage({progress:Math.round(e.progress||0),name:e.file})
   }})
  }
  const result=await recognizer(pcm,{language,task:'transcribe',do_sample:false,max_new_tokens:190,no_repeat_ngram_size:6})
  let text=result.text.trim()
  if(/(.{4,40}?)\1{3,}/u.test(text))text='[חזרה חשודה לבדיקה] '+text
  postMessage({text})
 }catch(e){postMessage({error:String(e.message||e).slice(0,180)})}
}
