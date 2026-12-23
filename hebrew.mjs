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
async function resource(path){
 const url=base+path
 let cache
 try{cache=await caches.open('kol-public-zipformer-v1');const hit=await cache.match(url);if(hit)return hit}catch{}
 const r=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer'})
 if(!r.ok)throw Error('הורדת Zipformer נכשלה · '+r.status)
 if(cache)try{await cache.put(url,r.clone())}catch{}
 return r
}
export async function loadZip(progress){
 const ort=await import('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.2/dist/ort.wasm.min.mjs')
 ort.env.wasm.numThreads=1
 ort.env.wasm.wasmPaths='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.2/dist/'
 const model=async name=>{
  const file=await resource('sherpa-onnx/'+name+'.int8.onnx')
  return ort.InferenceSession.create(await file.arrayBuffer(),{executionProviders:['wasm']})
 }
 progress(0)
 const [cfg,dictionary,encoder,decoder,joiner]=await Promise.all([
  resource('onnx/config.json').then(r=>r.json()),resource('sherpa-onnx/tokens.txt').then(r=>r.text()),model('encoder'),model('decoder'),model('joiner')])
 progress(100)
 const tokens=[]
 for(const line of dictionary.trim().split('\n')){const i=line.lastIndexOf(' ');tokens[Number(line.slice(i+1))]=line.slice(0,i)}
 const {T,decode_chunk_len:step,states}=cfg
 const tensor=(v,dims)=>new ort.Tensor('float32',v,dims)
 return async pcm=>{
  const fb=features(pcm),feed={},seq=[-1,0]
  for(const s of states){
   const length=s.shape.reduce((x,y)=>x*y,1)
   feed[s.name]=new ort.Tensor(s.type,s.type==='int64'?new BigInt64Array(length):new Float32Array(length),s.shape)
  }
  const decode=async()=> (await decoder.run({y:new ort.Tensor('int64',BigInt64Array.from(seq.slice(-2),BigInt),[1,2])})).decoder_out
  let context=await decode()
  for(let pos=0;pos<fb.length/80;pos+=step){
   const data=new Float32Array(T*80).fill(-15.9424)
   data.set(fb.subarray(pos*80,(pos+T)*80))
   feed.x=tensor(data,[1,T,80])
   const res=await encoder.run(feed)
   for(const s of states)feed[s.name]=res['new_'+s.name]
   const enc=res.encoder_out,dim=enc.dims.at(-1)
   for(let i=0;i<enc.dims[1]&&pos+i*4<fb.length/80;i++){
    const row=tensor(enc.data.subarray(i*dim,(i+1)*dim),[1,dim])
    const {logit}=await joiner.run({encoder_out:row,decoder_out:context})
    let best=0
    for(let j=1;j<logit.data.length;j++)if(logit.data[j]>logit.data[best])best=j
    if(best!==cfg.blank_id&&best!==cfg.unk_id){seq.push(best);context=await decode()}
   }
  }
  return seq.slice(2).map(i=>tokens[i]).join('').replace(/▁/g,' ').trim()
 }
}
