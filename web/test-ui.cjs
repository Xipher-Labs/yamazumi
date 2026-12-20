const assert=require('node:assert/strict'),R=require('./engine.cjs'),series=require('./series.cjs')
const st='2026-12-20',xs=R.demo(st)
assert.deepEqual(R.parse(R.csv(xs)),xs)
for(let k of Object.keys(R.ritmos)){
 let count=0,tot=0,last=null
 const archive=R.history(xs,k,st)
 for(let r of archive){
  assert.equal(R.period(r.start,k).end,r.end)
  assert.equal(R.next(R.prev(r)).start,r.start)
  if(last)assert.ok(last<r.start)
  last=r.end;count+=r.producidos;tot+=r.costoUSD
  let graph=series(xs,r,st,R)
  assert.ok(Math.abs(graph.reduce((sum,item)=>sum+item.cost,0)-r.costoUSD)<1e-5)
  if(r.costoPorCambioUSD!==null)assert.ok(Math.abs(r.costoPorCambioUSD-r.intensidadUSD*r.overhead/r.yield)<1e-6)
 }
 assert.equal(count,xs.length);assert.ok(Math.abs(tot-R.totals(xs,st).costoUSD)<1e-5)
}
assert.equal(R.period('2024-02-15','mes').end,'2024-02-29')
assert.equal(R.period('2026-01-01','semana').start,'2025-12-29')
assert.equal(R.period('2026-01-08','dos').start,'2026-01-08')
assert.equal(R.period('2026-01-18','catorce').start,'2026-01-05')
assert.equal(R.period('2026-09-30','trimestre').start,'2026-07-01')
assert.equal(R.period('2026-12-31','anio').end,'2026-12-31')
assert.throws(()=>R.validate([xs[0],xs[0]]))
assert.throws(()=>R.validate([{...xs[1],directo:-1}]))
const ref=Array.from({length:50},(_,i)=>({...xs[1],id:String(i),fecha:'2026-03-01',directo:5,coordinacion:1,estado:i<40?'vigente':'descartado'}))
assert.equal(R.totals(ref,st).costoPorCambioUSD,7.5)
assert.equal(R.totals(ref.slice(40),st).costoPorCambioUSD,null)
assert.equal(R.totals(ref,'2026-03-30').pendientes,50)
assert.equal(R.totals(ref,'2026-03-31').pendientes,0)
console.log('OK · seis calendarios, límites, fórmula, suma de gráficos y validación de datos')
