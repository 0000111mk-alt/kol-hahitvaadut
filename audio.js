'use strict'
// Source readers are pull-based: the iterator waits while the recognizer handles the current block.
const AudioFlow=(()=>{
 const rate=16000,limit=28*rate,small=32*1024*1024
 function boundary(pcm){
  // Seek a low-energy ~180 ms interval in the last 8 seconds. Keep every sample, including pauses.
  if(pcm.length<limit)return pcm.length
  const frame=320,levels=[]
  for(let i=20*rate;i<limit;i+=frame){
   let energy=0
   for(let j=i;j<i+frame;j++)energy+=pcm[j]*pcm[j]
   levels.push(Math.sqrt(energy/frame))
  }
  const sorted=levels.slice().sort((a,b)=>a-b)
  if(sorted[320]<.0001)return limit
  const threshold=Math.max(.0002,Math.min(sorted[320]*.32,sorted[25]*1.65+.00015))
  let best=Infinity,at=limit
  for(let i=levels.length-5;i>=4;i--){
   let max=0
   for(let j=i-4;j<=i+4;j++)max=Math.max(max,levels[j])
   const cost=max+threshold*(levels.length-i)/levels.length*.6
   if(max<=threshold&&cost<best){best=cost;at=20*rate+i*frame}
  }
  return at
 }
 async function* divide(iter,active,adaptive=true){
  let block=new Float32Array(limit),n=0
  for await(const buf of iter){
   let offset=0
   while(offset<buf.length&&active()){
    const count=Math.min(limit-n,buf.length-offset)
    block.set(buf.subarray(offset,offset+count),n);offset+=count;n+=count
    if(n===limit){
     const cut=adaptive?boundary(block):limit
     const ready=cut===limit?block:block.slice(0,cut)
     const next=new Float32Array(limit)
     next.set(block.subarray(cut));block=next;n=limit-cut
     yield ready
    }
   }
   if(!active())return
  }
  if(n&&active())yield block.slice(0,n)
 }
 // Keep at most a few blocks locally even when a file is several GB. End is exclusive.
 function ranged(size,fetchPart,unit=2*1024*1024){
  const cache=new Map()
  return async(start,end)=>{
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>size||end<=start)throw Error('טווח קריאה לא תקין.')
   const result=new Uint8Array(end-start)
   for(let pos=start;pos<end;){
    const lo=Math.floor(pos/unit)*unit,hi=Math.min(lo+unit,size)
    if(!cache.has(lo)){
     if(cache.size>=3)cache.delete(cache.keys().next().value)
     cache.set(lo,Promise.resolve().then(()=>fetchPart(lo,hi)))
    }
    let bytes
    try{bytes=await cache.get(lo)}catch(e){cache.delete(lo);throw e}
    if(bytes.length!==hi-lo)throw Error('התקבלה תשובה חלקית. נסו להמשיך מהקטע האחרון.')
    const next=Math.min(end,hi)
    result.set(bytes.subarray(pos-lo,next-lo),pos-start);pos=next
   }
   return result
  }
 }
 async function* media(f,from,until,active){
  const M=await import('https://cdn.jsdelivr.net/npm/mediabunny@1.66.8/dist/bundles/mediabunny.min.mjs')
  const source=f.read?new M.CustomSource({getSize:()=>f.size,read:f.read,prefetchProfile:'fileSystem',maxCacheSize:4*1024*1024}):new M.BlobSource(f,{maxCacheSize:8*1024*1024})
  const input=new M.Input({source,formats:M.ALL_FORMATS})
  try{
   const track=await input.getPrimaryAudioTrack()
   if(!track||!await track.canDecode())throw Error('הדפדפן אינו תומך בקידוד השמע. נסו Chrome עדכני או המירו ל־MP3 או ל־Ogg Opus.')
   const sink=new M.AudioBufferSink(track)
   const origin=await track.getFirstTimestamp()
   const min=Math.round(from*rate),max=Math.round(until*rate)
   let hz=0,buf,used=0,base=0,cursor=min
   async function flush(){
    const end=Math.round((base+used/hz)*rate)
    const begin=Math.round(base*rate)
    const length=end-begin
    if(length<=0||end<=cursor||begin>=max)return null
    let data
    if(hz===rate)data=buf.slice(0,used)
    else{
     // OfflineAudioContext provides a band-limited resampler. Only a few seconds are present.
     const ac=new OfflineAudioContext(1,length,rate),s=ac.createBufferSource()
     s.buffer=ac.createBuffer(1,used,hz);s.buffer.copyToChannel(buf.subarray(0,used),0)
     s.connect(ac.destination);s.start()
     data=(await ac.startRendering()).getChannelData(0)
    }
    const lo=Math.max(0,cursor-begin),hi=Math.min(data.length,max-begin)
    cursor=Math.min(max,end)
    return data.subarray(lo,hi)
   }
   // A short preroll lets compressed codecs reconstruct the frame at a resume point.
   for await(const part of sink.buffers(origin+Math.max(0,from-1),Number.isFinite(until)?origin+until:undefined)){
    if(!active())return
    const b=part.buffer
    if(!hz){hz=b.sampleRate;buf=new Float32Array(hz*4)}
    if(hz!==b.sampleRate)throw Error('קצב הדגימה השתנה באמצע ההקלטה.')
    let offset=0
    if(!used)base=part.timestamp-origin
    const channels=Array.from({length:b.numberOfChannels},(_,i)=>b.getChannelData(i))
    while(offset<b.length){
     if(!used){
      const t=Math.round(base*rate)
      while(cursor+2<t&&cursor<max&&active()){
       const gap=Math.min(t-cursor,rate*4,max-cursor)
       cursor+=gap;yield new Float32Array(gap)
      }
      if(!active()||cursor>=max)return
     }
     const n=Math.min(b.length-offset,buf.length-used)
     for(let i=0;i<n;i++){
      let s=0
      for(const ch of channels)s+=ch[offset+i]
      buf[used+i]=s/channels.length
     }
     offset+=n;used+=n
     if(used===buf.length){
      const next=await flush()
      base+=used/hz;used=0
      if(next?.length)yield next
      if(!active()||cursor>=max)return
     }
    }
   }
   if(used&&active()){const next=await flush();if(next?.length)yield next}
  }finally{input.dispose()}
 }
 async function* decoded(f,from,until,active){
  let started=false
  try{
   for await(const b of media(f,from,until,active)){started=true;yield b}
   return
  }catch(e){
   if(started||!active()||f.read)throw e
   const h=new TextDecoder().decode(await f.slice(0,128).arrayBuffer())
   if(f.size>small&&!(h.startsWith('OggS')&&h.includes('OpusHead')))throw e
  }
  let pos=0
  for await(const buf of samples(f,active,true)){
   const lo=Math.max(0,Math.round(from*rate)-pos),hi=Math.min(buf.length,Math.round(until*rate)-pos)
   if(hi>lo)yield buf.subarray(lo,hi)
   pos+=buf.length
   if(pos>=until*rate||!active())break
  }
 }
 function windows(f,from,until,active,adaptive=true){
  return divide(decoded(f,from,until,active),active,adaptive)
 }
 async function clip(f,start,end,active){
  const chunks=[]
  let n=0
  for await(const b of decoded(f,start,Math.min(end,start+90),active)){chunks.push(b);n+=b.length}
  if(!n||!active())throw Error('אין שמע בטווח הקטע.')
  return wav(chunks,n)
 }
 function wav(chunks,n){
  const bytes=new ArrayBuffer(n*2+44),v=new DataView(bytes)
  for(const [at,text] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])for(let j=0;j<text.length;j++)v.setUint8(at+j,text.charCodeAt(j))
  for(const [i,num] of [[4,36+n*2],[16,16],[24,rate],[28,rate*2],[40,n*2]])v.setUint32(i,num,true)
  for(const [i,num] of [[20,1],[22,1],[32,2],[34,16]])v.setUint16(i,num,true)
  let p=44
  for(const b of chunks)for(const x of b){v.setInt16(p,Math.max(-32768,Math.min(32767,x*32768)),true);p+=2}
  return new Blob([bytes],{type:'audio/wav'})
 }
 return {wav,windows,clip,divide,boundary,ranged,small}
})()
if(typeof module!=='undefined')module.exports=AudioFlow
