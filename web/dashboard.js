function activateDashboard(){
 const R=Reportes,embedded=window.yzSource||null
 const node=id=>document.getElementById(id)
 const data=embedded?R.validate(embedded.rows):R.demo('2026-12-20')
 const home=document.querySelector('main'),panel=node('reports'),topbar=document.querySelector('header'),foot=document.querySelector('footer')
 const dateText=x=>new Date(x).toLocaleDateString('es-AR',{timeZone:'UTC',day:'numeric',month:'short',year:'numeric'})
 const percent=n=>n==null?'—':(n*100).toLocaleString('es-AR',{maximumFractionDigits:1})+' %'
 const integer=n=>n.toLocaleString('es-AR',{maximumFractionDigits:1}),usd=n=>'USD '+price(n)
 const select=node('repo'),picker=node('when'),freq=node('freq'),artwork=node('series')
 let anchor,all,chosen,asOf,demo,current,summary,values=[],cursor=-1,live=false,frame=0
 const text=(id,s)=>node(id).textContent=s
 const add=(parent,tag,value)=>{const child=document.createElement(tag);child.textContent=value;parent.appendChild(child);return child}
 function setSource(rows,date,isDemo){
  all=rows;asOf=date;demo=isDemo
  select.replaceChildren(new Option('Todos los repositorios',''),...[...new Set(all.map(x=>x.repo))].sort().map(s=>new Option(s,s)))
  text('sourceText',(demo?'Datos simulados':all===data?'Fuente sincronizada':'Archivo local')+'  /  Corte al '+dateText(asOf))
  freq.value='mes';picker.max=asOf;picker.min=all[0].fecha
  let last=R.history(all,'mes',asOf)
  if(!last.length)throw Error('No hay cambios hasta el día de corte.')
  current=demo?last.filter(x=>x.estado==='Cerrado').at(-1)||last.at(-1):last.at(-1)
  anchor=current.end>asOf?asOf:current.end
  refresh()
 }
 function download(name,body){
  const url=URL.createObjectURL(new Blob(['\uFEFF',body],{type:'text/csv;charset=utf-8'}))
  const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)
 }
 function point(i){
  if(!values.length)return
  cursor=Math.max(0,Math.min(i,values.length-1))
  const row=values[cursor]
  text('cursor',row.label+'   ·   '+usd(row.cost)+'   ·   '+row.count+(row.count===1?' cambio':' cambios'))
  artwork.setAttribute('aria-valuenow',cursor+1);artwork.setAttribute('aria-valuetext',node('cursor').textContent)
  paint(1)
 }
 function paint(progress){
  if(!live||!values.length)return
  const compact=artwork.getBoundingClientRect().width<520,w=compact?560:900
  if(artwork.width!==w*2){artwork.width=w*2;artwork.height=700}
  const ctx=artwork.getContext('2d');ctx.setTransform(2,0,0,2,0,0)
  profile(ctx,values,progress,cursor,compact)
 }
 function reveal(){
  cancelAnimationFrame(frame)
  if(!live)return
  const start=performance.now()
  function play(t){
   const q=reduced.matches?1:Math.max(0,Math.min(1,(t-start)/880))
   paint(1-(1-q)**3)
   if(q<1)frame=requestAnimationFrame(play)
  }
  frame=requestAnimationFrame(play)
 }
 function refresh(){
  chosen=all.filter(r=>!select.value||r.repo===select.value)
  const lastClosed=R.history(chosen,freq.value,asOf).filter(p=>p.estado==='Cerrado').at(-1)
  node('closed').disabled=!lastClosed||lastClosed.start===current.start
  node('closed').onclick=()=>{if(lastClosed){current=lastClosed;anchor=current.end;refresh()}}
  const s=summary=R.report(chosen,current,asOf),prior=R.prev(current),before=R.report(chosen,prior,asOf)
  const value=s.costoPorCambioUSD
  picker.value=anchor
  text('range',dateText(s.start)+' – '+dateText(s.end))
  node('prior').disabled=prior.end<all[0].fecha
  node('after').disabled=current.end>=asOf
  text('unit',value===null?(s.pendientes?'Pendiente':s.producidos?'Sin entregas':'Sin datos'):usd(value))
  let comparison=s.estado
  if(value!==null&&before.costoPorCambioUSD>0&&s.estado==='Cerrado'){
   const delta=value/before.costoPorCambioUSD-1
   comparison=(delta>0?'+':'')+percent(delta)+' frente al período anterior'
  }
  text('compare',comparison)
  text('basis',s.producidos?integer(s.producidos)+' cambios producidos · '+integer(s.tokens)+' tokens · '+usd(s.costoUSD)+' en total.':'Este período no tiene registros. Probá otra fecha o repositorio.')
  node('numbers').replaceChildren()
  for(const [name,v] of [['Yield',percent(s.yield)],['Intensidad',s.intensidadUSD==null?'—':usd(s.intensidadUSD)],['Latencia mediana',s.medianaMin==null?'—':integer(s.medianaMin)+' min'],['Overhead',s.overhead==null?'—':price(s.overhead)+'×'],['Entregas vigentes',s.producidos?integer(s.vigentes):'—']]){
   const d=add(node('numbers'),'div','');add(d,'span',name);add(d,'strong',v)
  }
  text('complete',s.estado+' · '+s.vigentes+' vigentes, '+s.descartados+' descartados y '+s.pendientes+' pendientes.'+(s.pendientes?' Esperamos los resultados a 30 días antes de publicar el costo unitario.':'')+(s.end>asOf?' Datos hasta el '+dateText(asOf)+'.':''))
  values=buildSeries(chosen,current,asOf,R)
  artwork.setAttribute('aria-valuemax',values.length)
  text('step',s.kind==='anio'?'Por mes':s.kind==='trimestre'?'Por intervalos de 7 días':'Por día')
  node('rows').replaceChildren()
  for(let i=0;i<values.length;i++){
   const v=values[i],tr=add(node('rows'),'tr','')
   for(const cell of [dateText(v.start)+(v.start===v.end?'':' – '+dateText(v.end)),integer(v.count),integer(v.tokens),price(v.cost)])add(tr,'td',cell)
   tr.onpointerenter=()=>point(i);tr.onclick=()=>point(i)
  }
  point(values.findIndex(x=>x.cost===Math.max(...values.map(v=>v.cost))));reveal()
 }
 artwork.onpointermove=e=>{const b=artwork.getBoundingClientRect(),w=artwork.width/2;point(Math.floor(((e.clientX-b.left)*w/b.width-48)/(w-80)*values.length))}
 artwork.onclick=artwork.onpointermove
 artwork.onkeydown=e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();point(e.key==='Home'?0:e.key==='End'?values.length-1:cursor+(e.key==='ArrowLeft'?-1:1))}}
 node('prior').onclick=()=>{current=R.prev(current);anchor=current.end;refresh()};node('after').onclick=()=>{current=R.next(current);anchor=current.end>asOf?asOf:current.end;refresh()}
 picker.onchange=()=>{if(picker.value&&picker.validity.valid){anchor=picker.value;current=R.period(anchor,freq.value);refresh()}else picker.value=anchor}
 freq.onchange=()=>{anchor=picker.value;current=R.period(anchor,freq.value);refresh()}
 select.onchange=refresh
 const setup=node('setup')
 function mode(cal){
  node('sourceList').hidden=cal;node('timetable').hidden=!cal
  node('sourcesTab').setAttribute('aria-pressed',!cal)
  node('timesTab').setAttribute('aria-pressed',cal)
  setup.scrollTop=0
 }
 function line(parent,value,name,caption,checked){
  const row=add(node(parent),'label','');row.className='pickRow'
  const box=add(row,'input','');box.type='checkbox';box.checked=checked;box.value=value
  add(row,'span',name);add(row,'small',caption);return box
 }
 const services=[['GitHub','PR y revisiones'],['GitHub Actions','Ejecuciones de CI'],['Codex','Uso y costos'],['Claude Code','Uso y costos'],['OpenTelemetry','Trazas'],['Apache DevLake','Historial'],['Grafana','Visualización']]
 const sources=services.map(([a,b])=>line('providers',a,a,b,true))
 const periods=Object.entries(R.ritmos).map(([k,v])=>line('dates',k,v,'',k!=='dos'))
 const summaryLine=()=>{
  const n=sources.filter(x=>x.checked).length,m=periods.filter(x=>x.checked).length
  return 'Simulación · '+n+(n===1?' servicio':' servicios')+' · '+m+(m===1?' frecuencia':' frecuencias')
 }
 const update=()=>{
  for(const box of periods)box.parentElement.lastChild.textContent=dateText(R.next(R.period(asOf,box.value)).start)
  text('selection',summaryLine()+'. Los cambios duran hasta recargar la página.')
 }
 let saved=[...sources,...periods].map(x=>x.checked)
 function openSetup(cal){
  ;[...sources,...periods].forEach((x,i)=>x.checked=saved[i])
  update();mode(cal);setup.showModal()
 }
 node('settings').onclick=()=>openSetup(false)
 node('scheduleNote').onclick=()=>openSetup(true)
 node('sourcesTab').onclick=()=>mode(false)
 node('timesTab').onclick=()=>mode(true)
 node('nextStep').onclick=()=>{mode(true);node('timesTab').focus()}
 node('leave').onclick=()=>setup.close()
 setup.onchange=update
 node('applyPlan').onclick=()=>{
  saved=[...sources,...periods].map(x=>x.checked)
  text('scheduleNote',summaryLine()+' · Editar');node('scheduleNote').hidden=false;setup.close()
 }

 node('choose').onclick=()=>{setup.close();node('file').click()}
 node('file').onchange=async e=>{
  const f=e.target.files[0];if(!f)return
  try{
   if(f.size>24000000)throw Error('El archivo supera 24 MB.')
   const rows=R.parse(await f.text())
   if(rows.at(-1).fecha>R.today())throw Error('La fuente contiene fechas futuras.')
   setSource(rows,R.today(),false);text('errors','')
  }catch(err){text('errors','No se importó el archivo. '+err.message)}
  e.target.value=''
 }
 node('template').onclick=()=>download('Yamazumi-muestra.csv',R.csv(R.demo('2026-12-20').slice(-500)))
 function reset(){setSource(data,embedded?embedded.asOf:'2026-12-20',!embedded||embedded.demo===true);text('errors','')}
 node('demo').onclick=reset
 node('print').onclick=()=>{cancelAnimationFrame(frame);paint(1);window.print()}
 node('download').onclick=()=>{
  const r=summary
  const totals=[...Object.keys(r),'repo','simulado'].join(',')+'\n'+[...Object.values(r),select.value||'todos',demo].join(',')
  download('Yamazumi-'+r.kind+'-'+r.start+'.csv',totals+'\n')
 }
 node('docpeak').style.backgroundImage='url("'+img.src+'")'
 node('exampleFile').onclick=()=>download('Yamazumi-muestra.csv',node('exampleText').textContent+'\n')
 for(const btn of elements('.snippet button')){
  btn.onclick=async()=>{
   const pre=btn.previousElementSibling
   try{await navigator.clipboard.writeText(pre.textContent);btn.textContent='Copiado'}
   catch{const area=document.createRange();area.selectNodeContents(pre);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(area);btn.textContent='Texto seleccionado'}
   setTimeout(()=>btn.textContent='Copiar',2100)
  }
 }

 function route(){
  const path=location.hash,docs=['#docs','#docs-install','#docs-data','#docs-env','#docs-repo'].includes(path)
  if(setup.open)setup.close()
  node('docs').hidden=!docs
  elements('#docs aside a').forEach(a=>a.hash===path?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'))
  document.title=docs?'Documentación · Yamazumi':path==='#reportes'?'Reporte de entrega · Yamazumi':'Yamazumi — El costo de un cambio con IA'

  live=location.hash==='#reportes';home.hidden=live||docs;panel.hidden=!live
  document.body.classList.toggle('reporting',live)
  topbar.querySelector('nav').hidden=live||docs;topbar.querySelector('.menu').hidden=live||docs;node('homeBack').hidden=!live&&!docs
  foot.hidden=live||docs
  if(live){window.scrollTo({top:0,behavior:'instant'});refresh()}
  else if(docs&&path!=='#docs')node(path.slice(1)).scrollIntoView({block:'start'})
  else if(docs||location.hash==='#arriba')window.scrollTo({top:0,behavior:'instant'})
 }
 window.addEventListener('hashchange',route);window.addEventListener('resize',()=>paint(1))
 reset();route();document.fonts.ready.then(()=>paint(1)).catch(()=>text('cursor','Consultá el detalle de la tabla.'))
}
activateDashboard()
