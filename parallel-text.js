'use strict'
// Match a transcribed recording to its own parallel text. No nearest-topic retrieval.
// A proposed gap is bracketed by two unambiguous three-word matches in the same row.
const ParallelText=(()=>{
 const E=typeof Engine==='undefined'?require('./engine.js'):Engine
 function tokenize(text){
  const list=[]
  for(const m of text.matchAll(/[א-תװ-ײa-zA-Z0-9][א-תװ-ײa-zA-Z0-9\u0591-\u05bd\u05bf\u05c1\u05c2״׳"'’]*/gu)){
   const key=E.norm(m[0].replace(/װ/g,'וו').replace(/ױ/g,'וי').replace(/ײ/g,'יי'))
   if(key)list.push({key,start:m.index,stop:m.index+m[0].length})
  }
  return list
 }
 const triple=(w,i)=>w[i].key+' '+w[i+1].key+' '+w[i+2].key
 function build(text){
  if(typeof text!=='string'||text.length>1500000)throw Error('אפשר להשוות עד מיליון וחצי תווים בכל פעם.')
  const w=tokenize(text),keys=new Map()
  for(let i=0;i<w.length-2;i++){
   const k=triple(w,i)
   keys.set(k,keys.has(k)?-1:i)
  }
  const span=(a,start,stop,s)=>s.slice(a[start].start,a[stop-1].stop)
  function match(source){
   if(!source||source.length>7000||/^\s*\[/.test(source))return null
   const v=tokenize(source)
   if(v.length<7||v.length>450)return null
   let prev=null
   const changes=[]
   for(let i=0;i<v.length-2;i++){
    const j=keys.get(triple(v,i))
    if(!(j>=0))continue
    if(prev){
     const x=prev.i+3,y=prev.j+3
     // Repeated quotations and editorial insertions must not shift the rest of the alignment.
     if(j<=prev.j)return null
     if(i>x&&j>y&&i-x<=3&&j-y<=3&&Math.abs((i-x)-(j-y))<=1){
      const from=span(v,x,i,source),to=span(w,y,j,text)
      const context=span(w,prev.j,j+3,text)
      const old=span(v,prev.i,i+3,source)
      if(!/[\d\[\]\n\r]/.test(from+to)&&!/[\[\]…]/.test(context+old)&&
         !/[.!?]\s/.test(context+old)&&to.length<80&&E.norm(from)!==E.norm(to)){
       const risk=/(?:^|\s)(?:לא|שלא|אין|אל|אינו|אינה|בלי|ניט|נישט|קיין|אחד|שני|הרב|הרבי|רבי)(?:$|\s)/u
       if(!risk.test(from)&&!risk.test(to))changes.push({start:v[x].start,stop:v[i-1].stop,from,to,context,word:y+1})
      }
     }
    }
    prev={i,j}
   }
   if(!changes.length)return null
   let next=source
   for(let k=changes.length-1;k>=0;k--){const c=changes[k];next=next.slice(0,c.start)+c.to+next.slice(c.stop)}
   return {next,changes}
  }
  return {match,words:w.length}
 }
 return {build}
})()
if(typeof module!=='undefined')module.exports=ParallelText
