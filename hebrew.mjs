// Streaming Zipformer2 Hebrew by Yakov Kolani, CC BY 4.0. See README for attribution.
// 16 kHz, 25ms Povey windows, 10ms shift, 80 log-mel bands, no dithering.
const pow=2*Math.PI,windowFn=Float64Array.from({length:400},(_,i)=>(.5-.5*Math.cos(pow*i/399))**.85)
const bitrev=Array.from({length:512},(_,i)=>parseInt(i.toString(2).padStart(9,'0').split('').reverse().join(''),2))
const sin=Float64Array.from({length:256},(_,i)=>Math.sin(-pow*i/512))
const cos=Float64Array.from(sin,(_,i)=>Math.cos(-pow*i/512))
const mel=f=>Math.log1p(f/700)
const bins=Array.from({length:256},(_,i)=>81*(mel(i*16000/512)-mel(20))/(mel(7600)-mel(20)))
export function features(pcm){
 const count=Math.ceil((pcm.length+8000)/160)
 const out=new Float32Array(count*80),re=new Float64Array(512),im=new Float64Array(512)
 for(let f=0;f<count;f++){
  const start=f*160-120
  let mean=0
  for(let j=0;j<400;j++){let k=start+j;mean+=pcm[k<0?-k-1:k]||0}
  mean/=400;re.fill(0);im.fill(0)
  let prev=0
  for(let j=0;j<400;j++){
   let k=start+j,v=(pcm[k<0?-k-1:k]||0)-mean
   re[bitrev[j]]=(v-.97*(j?prev:v))*windowFn[j];prev=v
  }
  for(let h=1;h<512;h*=2)for(let b=0;b<512;b+=2*h)for(let i=b;i<b+h;i++){
   const j=i+h,k=(i-b)*256/h,u=cos[k]*re[j]-sin[k]*im[j],v=sin[k]*re[j]+cos[k]*im[j]
   re[j]=re[i]-u;im[j]=im[i]-v;re[i]+=u;im[i]+=v
  }
  for(let i=1;i<256;i++){
   const bin=bins[i],lo=Math.floor(bin),t=bin-lo,p=re[i]**2+im[i]**2
   if(lo>=1&&lo<=80)out[f*80+lo-1]+=p*(1-t)
   if(lo>=0&&lo<80)out[f*80+lo]+=p*t
  }
 }
 for(let i=0;i<out.length;i++)out[i]=Math.log(Math.max(1.1920929e-7,out[i]))
 return out
}
const base='https://huggingface.co/ivrit-ai/zipformer2-66m-streaming-he/resolve/main/'
// ivrit-ai/zipformer2-66m-streaming-he, revision ee769a2a13b887f91572eec349458bfb0fe79e7a
const manifest={
 'onnx/config.json':[10365,'6ad75405069d306cf96f1642e8093f7642773f40082c39a0ce7a3d270b1db920'],
 'sherpa-onnx/decoder.int8.onnx':[1049105,'feb03e7c8aa761593a9284a6fa1e91259be3702de75f630062256c1a59c5a906'],
 'sherpa-onnx/encoder.int8.onnx':[70478964,'6c6febcb74a09435315a1d872a6539f6e7fc2c333533f14c74edc0e85c49ffcd'],
 'sherpa-onnx/joiner.int8.onnx':[771805,'1d2c6d8e6dabc5eb52de52e95718e9bdfbffbfe7ead3808fb5ffd74e83bd9cae'],
 'sherpa-onnx/tokens.txt':[17086,'e4ebb5e72a6aeef47437a55fa2308ebbedb7c51c557de7a89bf965c23ea9af4a'],
}
async function verified(response,path){
 const [size,digest]=manifest[path]
 if(response.status!==200||response.headers.get('content-type')?.includes('text/html'))throw Error('התקבלה תשובה שגויה')
 const bytes=await response.arrayBuffer()
 if(bytes.byteLength!==size)throw Error('גודל הקובץ שגוי')
 const hash=await crypto.subtle.digest('SHA-256',bytes)
 if(Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')!==digest)throw Error('תוכן הקובץ שגוי')
 return bytes
}
async function resource(path){
 const url=base+path
 let cache
 try{
  cache=await caches.open('kol-public-zipformer-v1')
  const hit=await cache.match(url)
  if(hit){
   try{return await verified(hit,path)}
   catch{await cache.delete(url)}
  }
 }catch{}
 for(let attempt=0;attempt<2;attempt++){
  try{
   const res=await fetch(url+(attempt?'?download=true':''),{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(180000)})
   if(res.status===401||res.status===403||res.status===429)break
   const bytes=await verified(res,path)
   if(cache)try{await cache.put(url,new Response(bytes))}catch{}
   return bytes
  }catch{}
 }
 throw Error('לא התקבל קובץ מודל תקין ('+path.split('/').pop()+'). בדקו את הגישה ל־Hugging Face.')
}
export async function loadZip(progress){
 const ort=await import('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.2/dist/ort.wasm.min.mjs')
 ort.env.wasm.numThreads=1
 ort.env.wasm.wasmPaths='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.2/dist/'
 const model=async name=>{
  const file=await resource('sherpa-onnx/'+name+'.int8.onnx')
  return ort.InferenceSession.create(file,{executionProviders:['wasm']})
 }
 progress(0)
 const [cfg,dictionary,encoder,decoder,joiner]=await Promise.all([
  resource('onnx/config.json').then(r=>JSON.parse(new TextDecoder().decode(r))),resource('sherpa-onnx/tokens.txt').then(r=>new TextDecoder().decode(r)),model('encoder'),model('decoder'),model('joiner')])
 progress(100)
 const tokens=[]
 for(const line of dictionary.trim().split('\n')){const i=line.lastIndexOf(' ');tokens[Number(line.slice(i+1))]=line.slice(0,i)}
 const {T,decode_chunk_len:step,states}=cfg
 const tensor=(v,dims)=>new ort.Tensor('float32',v,dims)
 return async(pcm,language,width=1,hints=[])=>{
  const vocabulary=buildVocabulary(hints)
  width=[1,2,3,4].includes(width)?width:1
  const fb=features(pcm),feed={}
  for(const s of states){
   const length=s.shape.reduce((x,y)=>x*y,1)
   feed[s.name]=new ort.Tensor(s.type,s.type==='int64'?new BigInt64Array(length):new Float32Array(length),s.shape)
  }
  // Context-dependent decoder outputs can be reused across identical two-token histories.
  const contexts=new Map()
  async function decode(ids){
   const pair=ids.slice(-2),key=pair.join(',')
   if(!contexts.has(key))contexts.set(key,(await decoder.run({y:new ort.Tensor('int64',BigInt64Array.from(pair,BigInt),[1,2])})).decoder_out)
   return contexts.get(key)
  }
  let beams=[{ids:[-1,0],times:[],key:'',score:0,term:'',bias:0}]
  for(let pos=0;pos<fb.length/80;pos+=step){
   const data=new Float32Array(T*80).fill(-15.9424)
   data.set(fb.subarray(pos*80,(pos+T)*80))
   feed.x=tensor(data,[1,T,80])
   const res=await encoder.run(feed)
   for(const s of states)feed[s.name]=res['new_'+s.name]
   const enc=res.encoder_out,dim=enc.dims.at(-1)
   for(let i=0;i<enc.dims[1]&&pos+i*4<fb.length/80;i++){
    const row=tensor(enc.data.subarray(i*dim,(i+1)*dim),[1,dim])
    if(width===1){
     const best=beams[0],ctx=await decode(best.ids)
     const {logit}=await joiner.run({encoder_out:row,decoder_out:ctx})
     const v=logit.data
     let id=0,runner=-Infinity,top=-Infinity
     for(let j=0;j<v.length;j++){
      if(v[j]>v[id])id=j
      if(j===cfg.blank_id||j===cfg.unk_id)continue
      if(v[j]>top){runner=top;top=v[j]}else if(v[j]>runner)runner=v[j]
     }
     if(id!==cfg.blank_id&&id!==cfg.unk_id){
      best.ids.push(id)
      best.times.push([Math.min(Math.round(pcm.length/16),10*(pos+i*4)),top-runner<1.1])
     }
     continue
    }
    const merged=new Map(),cache=new Map()
    for(const h of beams){
     const ctx=await decode(h.ids)
     if(!cache.has(ctx)){
      const {logit}=await joiner.run({encoder_out:row,decoder_out:ctx})
      cache.set(ctx,choices(logit.data,width,cfg.unk_id))
     }
     for(const {id,score,weak} of cache.get(ctx)){
      const blank=id===cfg.blank_id||id===cfg.unk_id
      const key=blank?h.key:h.key+','+id
      const term=blank?h.term:(h.term+tokens[id]).split('▁').at(-1).slice(-30)
      const bias=blank?h.bias:(vocabulary.get(term)||0)
      // The boost is provisional until a word boundary. It cannot add a token outside the acoustic shortlist.
      const previous=!blank&&tokens[id].includes('▁')&&h.bias===1.55?0:h.bias
      const candidate={key,term,bias,score:h.score+score+bias-previous,ids:blank?h.ids:h.ids.concat(id),
       times:blank?h.times:h.times.concat([[Math.min(Math.round(pcm.length/16),10*(pos+i*4)),weak]])}
      const old=merged.get(key)
      if(!old){merged.set(key,candidate);continue}
      // Merge paths differing only in emission time. Retain alignment of the stronger path.
      const winner=old.score>=candidate.score?old:candidate
      winner.score+=Math.log1p(Math.exp(-Math.abs(old.score-candidate.score)))
      merged.set(key,winner)
     }
    }
    beams=Array.from(merged.values()).sort((a,b)=>b.score-a.score).slice(0,width)
   }
  }
  const best=beams[0],pieces=best.ids.slice(2).map(i=>tokens[i])
  const text=pieces.join('').replace(/▁/g,' ').trim()
  return {weak:best.times.filter(t=>t[1]).length,count:pieces.length,text,marks:wordMarks(pieces,best.times)}
 }
}

// Top hypotheses per frame. For greedy mode avoid softmax.
export function choices(logits,width,unknown){
 const top=[]
 let first=-Infinity,runner=-Infinity
 for(let i=0;i<logits.length;i++){
  const x=logits[i]
  if(i!==0&&i!==unknown){
   if(x>first){runner=first;first=x}else if(x>runner)runner=x
  }
  if(top.length===width&&x<=logits[top.at(-1)])continue
  let at=top.length
  while(at&&logits[top[at-1]]<x)at--
  top.splice(at,0,i)
  if(top.length>width)top.pop()
 }
 const max=logits[top[0]]
 let sum=0
 if(width>1)for(let i=0;i<logits.length;i++)if(logits[i]>max-24)sum+=Math.exp(logits[i]-max)
 const base=width>1?max+Math.log(sum):max
 return top.map(id=>({id,score:logits[id]-base,weak:logits[id]<first||first-runner<1.1}))
}
export function wordMarks(pieces,times){
 const marks=[]
 let space=true
 for(const [i,piece] of pieces.entries()){
  for(const ch of piece){
   if(ch==='▁'||/\s/u.test(ch)){space=true;continue}
   const [ms,weak]=times[i]
   if(space)marks.push([ms,ms,0])
   const last=marks.at(-1)
   last[1]=ms
   if(weak)last[2]=1
   space=false
  }
 }
 return marks
}

export function buildVocabulary(hints){
 const map=new Map()
 for(const word of hints.slice(0,180)){
  if(!/^[א-ת]{3,24}$/.test(word))continue
  for(let i=2;i<word.length;i++){
   const part=word.slice(0,i)
   if(!map.has(part))map.set(part,Math.min(.55,i*.12))
  }
  map.set(word,1.55)
 }
 return map
}
