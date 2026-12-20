function buildSeries(rows,p,asOf,engine){
 const month=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
 const inc=p.kind==='quarter'?7:1
 let result=[]
 for(let dt=p.start;dt<=p.end;){
  const idx=+dt.slice(5,7)-1
  const end=p.kind==='year'?engine.period(dt,'month').end:[p.end,engine.day(dt,inc-1)].sort()[0]
  const label=d=>month[+d.slice(5,7)-1]+' '+Number(d.slice(8))
  result.push({start:dt,end,key:p.kind==='year'?month[idx]:p.kind==='quarter'?label(dt):dt.slice(-2),label:p.kind==='year'?month[idx]:dt===end?label(dt):label(dt)+' – '+label(end),cost:0,count:0,tokens:0})
  dt=engine.day(end,1)
 }
 for(const r of rows){
  if(r.date<p.start||r.date>p.end||r.date>asOf)continue
  const q=result[p.kind==='year'?+r.date.slice(5,7)-1:Math.floor(engine.dif(p.start,r.date)/inc)]
  q.cost+=r.direct_usd+r.coordination_usd;q.count++;q.tokens+=r.tokens
 }
 return result.filter(x=>x.start<=asOf)
}
if(typeof module!=='undefined'&&module.exports)module.exports=buildSeries
