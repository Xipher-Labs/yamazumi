'use strict'
const Reportes=(()=>{
 const ritmos={semana:'Semanal',catorce:'Cada 14 días',dos:'Dos veces por semana',mes:'Mensual',trimestre:'Trimestral',anio:'Anual'}
 const iso=d=>new Date(d).toISOString().slice(0,10)
 const day=(s,n)=>iso(Date.parse(s)+86400000*n)
 const dif=(a,b)=>Math.round((Date.parse(b)-Date.parse(a))/86400000)
 const isDay=s=>typeof s==='string'&&/^(19|20|21)\d\d-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&iso(s)===s
 const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Argentina/Buenos_Aires',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
 function period(date,kind){
  if(!isDay(date)||!Object.hasOwn(ritmos,kind))throw Error('Fecha o frecuencia inválida.')
  let start,end
  const d=new Date(date),wd=(d.getUTCDay()+6)%7
  if(kind==='semana'||kind==='catorce'||kind==='dos'){
   const step=kind==='semana'?7:kind==='dos'?(wd<3?3:4):14
   const reset=kind==='dos'&&wd>=3?wd-3:kind==='catorce'?((dif('2026-01-05',date)%14+14)%14):wd
   start=day(date,-reset);end=day(start,step-1)
  }else{
   const step=kind==='mes'?1:kind==='trimestre'?3:12
   const m=Math.floor(d.getUTCMonth()/step)*step
   start=iso(Date.UTC(d.getUTCFullYear(),m,1));end=iso(Date.UTC(d.getUTCFullYear(),m+step,0))
  }
  return {start,end,kind}
 }
 const prev=p=>period(day(p.start,-1),p.kind),next=p=>period(day(p.end,1),p.kind)
 const fields=['id','fecha','repo','directo','coordinacion','tokens','minutos','estado']
 function validate(input){
  if(!Array.isArray(input)||input.length===0)throw Error('La fuente debe contener al menos un cambio.')
  const keys=new Set()
  return input.map((x,i)=>{
   const err=msg=>{throw Error('Cambio '+(i+1)+'. '+msg)}
   if(!x||typeof x!=='object'||fields.some(f=>!Object.hasOwn(x,f)))err('Faltan campos obligatorios.')
   let {id,fecha,repo,estado}=x
   if(![id,repo].every(v=>typeof v==='string'&&/^[\p{L}\d_#][\p{L}\d_.#/@:-]{0,119}$/u.test(v)))err('Revisá id y repo.')
   if(keys.has(repo+'|'+id))err('Cambio duplicado en el mismo repositorio.')
   keys.add(repo+'|'+id)
   if(!isDay(fecha))err('Usá una fecha válida AAAA-MM-DD.')
   if(!['vigente','descartado','pendiente'].includes(estado))err('Estado desconocido.')
   const num=k=>{
    const v=x[k]
    if(!['string','number'].includes(typeof v)||!/^\d+(?:\.\d{1,6})?$/.test(String(v))||!Number.isFinite(+v)||Number(v)>1e12)err('Revisá '+k+'. Usá punto decimal y valores no negativos.')
    return +v
   }
   const tokens=num('tokens')
   if(!Number.isSafeInteger(tokens))err('Los tokens deben ser enteros.')
   return {id,fecha,repo,directo:num('directo'),coordinacion:num('coordinacion'),tokens,minutos:num('minutos'),estado}
  }).sort((a,b)=>a.fecha.localeCompare(b.fecha))
 }
 function parse(s){
  s=s.replace(/^\uFEFF/,'').trim()
  if(s.startsWith('['))return validate(JSON.parse(s))
  const [head,...rows]=s.split(/\r?\n/).filter(s=>s.trim())
  if(head!==fields.join(','))throw Error('Usá la plantilla CSV o una lista JSON.')
  return validate(rows.map(s=>{
   const cols=s.split(',').map(t=>t.trim())
   if(cols.length!==fields.length)throw Error('Cantidad de columnas incorrecta.')
   return Object.fromEntries(fields.map((f,i)=>[f,cols[i]]))
  }))
 }
 const csv=xs=>fields.join(',')+'\n'+xs.map(r=>fields.map(k=>r[k]).join(',')).join('\n')+'\n'
 const sum=(xs,f)=>xs.reduce((s,x)=>s+x[f],0)
 function totals(rows,asOf){
  const known=rows.filter(r=>r.estado!=='pendiente'&&day(r.fecha,30)<=asOf)
  const kept=known.filter(x=>x.estado==='vigente').length,pending=rows.length-known.length
  const direct=sum(rows,'directo'),coord=sum(rows,'coordinacion'),spend=direct+coord
  const latency=rows.map(x=>x.minutos).sort((a,b)=>a-b),n=rows.length
  const median=n?(latency[(n-1)>>1]+latency[n>>1])/2:null
  return {producidos:n,vigentes:kept,descartados:known.length-kept,pendientes:pending,
   costoUSD:+spend.toFixed(6),tokens:sum(rows,'tokens'),medianaMin:median,
   intensidadUSD:n?direct/n:null,overhead:direct?spend/direct:null,yield:n&&!pending?kept/n:null,
   costoPorCambioUSD:kept&&!pending?spend/kept:null}
 }
 function report(xs,p,asOf){
  const items=xs.filter(r=>r.fecha>=p.start&&r.fecha<=p.end&&r.fecha<=asOf)
  const t=totals(items,asOf)
  return {...p,corte:asOf,estado:!items.length?'Sin datos':p.end>asOf?'En curso':t.pendientes?'En observación':'Cerrado',...t}
 }
 function history(xs,k,asOf){
  const buckets=new Map()
  for(const x of xs){
   if(x.fecha>asOf)continue
   const p=period(x.fecha,k)
   if(!buckets.has(p.start))buckets.set(p.start,{p,items:[]})
   buckets.get(p.start).items.push(x)
  }
  return [...buckets.values()].map(({p,items})=>report(items,p,asOf)).sort((a,b)=>a.start.localeCompare(b.start))
 }
 function demo(asOf){
  let seed=97,r=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296),rows=[]
  let id=0
  for(let i=0;i<766;i++){
   const fecha=day(asOf,i-765),n=Math.floor((1+6*r())*(new Date(fecha).getUTCDay()%6?1.6:.5))
   for(let j=0;j<n;j++){
    let amount=2+r()*6+Math.cos(i/9)
    rows.push({id:'pr-'+(++id),repo:['core','cli','web'][Math.floor(r()*3)],fecha,directo:+amount.toFixed(2),coordinacion:+(amount*(.07+r()*.29)).toFixed(2),tokens:Math.round(12000+45000*r()),minutos:Math.round(8+98*r()),estado:r()<.82?'vigente':'descartado'})
   }
  }
  return validate(rows.map(r=>day(r.fecha,30)>asOf?{...r,estado:'pendiente'}:r))
 }
 return {ritmos,fields,isDay,day,dif,today,period,prev,next,parse,validate,csv,totals,report,history,demo}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=Reportes
