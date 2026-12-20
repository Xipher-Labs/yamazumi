function buildSeries(rows,p,asOf,engine){
 const month=['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic']
 const inc=p.kind==='trimestre'?7:1
 let result=[]
 for(let dt=p.start;dt<=p.end;){
  const idx=+dt.slice(5,7)-1
  const end=p.kind==='anio'?engine.period(dt,'mes').end:[p.end,engine.day(dt,inc-1)].sort()[0]
  const label=d=>Number(d.slice(8))+' '+month[+d.slice(5,7)-1]
  result.push({start:dt,end,key:p.kind==='anio'?month[idx]:p.kind==='trimestre'?label(dt):dt.slice(-2),label:p.kind==='anio'?month[idx]:dt===end?label(dt):label(dt)+' – '+label(end),cost:0,count:0,tokens:0})
  dt=engine.day(end,1)
 }
 for(const r of rows){
  if(r.fecha<p.start||r.fecha>p.end||r.fecha>asOf)continue
  const q=result[p.kind==='anio'?+r.fecha.slice(5,7)-1:Math.floor(engine.dif(p.start,r.fecha)/inc)]
  q.cost+=r.directo+r.coordinacion;q.count++;q.tokens+=r.tokens
 }
 return result.filter(x=>x.start<=asOf)
}
if(typeof module!=='undefined'&&module.exports)module.exports=buildSeries
