'use strict'
const Reports=(()=>{
 const frequencies={week:'Weekly',fortnight:'Every 14 days','split-week':'Twice a week',month:'Monthly',quarter:'Quarterly',year:'Yearly'}
 const iso=d=>new Date(d).toISOString().slice(0,10)
 const day=(s,n)=>iso(Date.parse(s)+86400000*n)
 const dif=(a,b)=>Math.round((Date.parse(b)-Date.parse(a))/86400000)
 const isDay=s=>typeof s==='string'&&/^(19|20|21)\d\d-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&iso(s)===s
 const today=()=>new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
 function period(date,kind){
  if(!isDay(date)||!Object.hasOwn(frequencies,kind))throw Error('Invalid date or frequency.')
  let start,end
  const d=new Date(date),wd=(d.getUTCDay()+6)%7
  if(kind==='week'||kind==='fortnight'||kind==='split-week'){
   const step=kind==='week'?7:kind==='split-week'?(wd<3?3:4):14
   const reset=kind==='split-week'&&wd>=3?wd-3:kind==='fortnight'?((dif('2026-01-05',date)%14+14)%14):wd
   start=day(date,-reset);end=day(start,step-1)
  }else{
   const step=kind==='month'?1:kind==='quarter'?3:12
   const m=Math.floor(d.getUTCMonth()/step)*step
   start=iso(Date.UTC(d.getUTCFullYear(),m,1));end=iso(Date.UTC(d.getUTCFullYear(),m+step,0))
  }
  return {start,end,kind}
 }
 const prev=p=>period(day(p.start,-1),p.kind),next=p=>period(day(p.end,1),p.kind)
 const fields=['id','date','repo','direct_usd','coordination_usd','tokens','minutes','status']
 // Optional descriptive fields (JSON only): kept as plain text, shown with textContent.
 const extras={tier:40,area:40,executor:40,title:140,why:400}
 function validate(input){
  if(!Array.isArray(input)||input.length===0)throw Error('The source must contain at least one change.')
  const keys=new Set()
  return input.map((x,i)=>{
   const err=msg=>{throw Error('Change '+(i+1)+'. '+msg)}
   if(!x||typeof x!=='object'||fields.some(f=>!Object.hasOwn(x,f)))err('Required fields are missing.')
   let {id,date,repo,status}=x
   if(![id,repo].every(v=>typeof v==='string'&&/^[\p{L}\d_#][\p{L}\d_.#/@:-]{0,119}$/u.test(v)))err('Check id and repo.')
   if(keys.has(repo+'|'+id))err('Duplicate change in the same repository.')
   keys.add(repo+'|'+id)
   if(!isDay(date))err('Use a valid YYYY-MM-DD date.')
   if(!['kept','discarded','pending'].includes(status))err('Unknown status.')
   const num=k=>{
    const v=x[k]
    if(!['string','number'].includes(typeof v)||!/^\d+(?:\.\d{1,6})?$/.test(String(v))||!Number.isFinite(+v)||Number(v)>1e12)err('Check '+k+'. Use a decimal point and non-negative values.')
    return +v
   }
   const tokens=num('tokens')
   if(!Number.isSafeInteger(tokens))err('Tokens must be integers.')
   const row={id,date,repo,direct_usd:num('direct_usd'),coordination_usd:num('coordination_usd'),tokens,minutes:num('minutes'),status}
   for(const [k,max] of Object.entries(extras))if(typeof x[k]==='string'&&x[k].trim())row[k]=x[k].trim().slice(0,max)
   return row
  }).sort((a,b)=>a.date.localeCompare(b.date))
 }
 function parse(s){
  s=s.replace(/^﻿/,'').trim()
  if(s.startsWith('['))return validate(JSON.parse(s))
  const [head,...rows]=s.split(/\r?\n/).filter(s=>s.trim())
  if(head!==fields.join(','))throw Error('Use the CSV template or a JSON list.')
  return validate(rows.map(s=>{
   const cols=s.split(',').map(t=>t.trim())
   if(cols.length!==fields.length)throw Error('Wrong number of columns.')
   return Object.fromEntries(fields.map((f,i)=>[f,cols[i]]))
  }))
 }
 const csv=xs=>fields.join(',')+'\n'+xs.map(r=>fields.map(k=>r[k]).join(',')).join('\n')+'\n'
 const sum=(xs,f)=>xs.reduce((s,x)=>s+x[f],0)
 function totals(rows,asOf){
  const known=rows.filter(r=>r.status!=='pending'&&day(r.date,30)<=asOf)
  const kept=known.filter(x=>x.status==='kept').length,pending=rows.length-known.length
  const direct=sum(rows,'direct_usd'),coord=sum(rows,'coordination_usd'),spend=direct+coord
  const latency=rows.map(x=>x.minutes).sort((a,b)=>a-b),n=rows.length
  const median=n?(latency[(n-1)>>1]+latency[n>>1])/2:null
  return {produced:n,kept,discarded:known.length-kept,pending,
   costUSD:+spend.toFixed(6),tokens:sum(rows,'tokens'),medianMin:median,
   intensityUSD:n?direct/n:null,overhead:direct?spend/direct:null,yield:n&&!pending?kept/n:null,
   costPerChangeUSD:kept&&!pending?spend/kept:null}
 }
 function report(xs,p,asOf){
  const items=xs.filter(r=>r.date>=p.start&&r.date<=p.end&&r.date<=asOf)
  const t=totals(items,asOf)
  return {...p,asOf,state:!items.length?'No data':p.end>asOf?'In progress':t.pending?'Under observation':'Closed',...t}
 }
 function history(xs,k,asOf){
  const buckets=new Map()
  for(const x of xs){
   if(x.date>asOf)continue
   const p=period(x.date,k)
   if(!buckets.has(p.start))buckets.set(p.start,{p,items:[]})
   buckets.get(p.start).items.push(x)
  }
  return [...buckets.values()].map(({p,items})=>report(items,p,asOf)).sort((a,b)=>a.start.localeCompare(b.start))
 }
 function demo(asOf){
  let seed=97,r=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296),rows=[]
  let id=0
  for(let i=0;i<766;i++){
   const date=day(asOf,i-765),n=Math.floor((1+6*r())*(new Date(date).getUTCDay()%6?1.6:.5))
   for(let j=0;j<n;j++){
    let amount=2+r()*6+Math.cos(i/9)
    rows.push({id:'pr-'+(++id),repo:['core','cli','web'][Math.floor(r()*3)],date,direct_usd:+amount.toFixed(2),coordination_usd:+(amount*(.07+r()*.29)).toFixed(2),tokens:Math.round(12000+45000*r()),minutes:Math.round(8+98*r()),status:r()<.82?'kept':'discarded'})
   }
  }
  return validate(rows.map(r=>day(r.date,30)>asOf?{...r,status:'pending'}:r))
 }
 return {frequencies,fields,isDay,day,dif,today,period,prev,next,parse,validate,csv,totals,report,history,demo}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=Reports
