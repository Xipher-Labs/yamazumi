function activateDashboard(){
 const R=Reports,embedded=window.yzSource||null
 const node=id=>document.getElementById(id)
 const data=embedded?R.validate(embedded.rows):R.demo('2026-12-20')
 const home=document.querySelector('main'),panel=node('reports'),topbar=document.querySelector('header'),foot=document.querySelector('footer')
 const dateText=x=>new Date(x).toLocaleDateString('en-US',{timeZone:'UTC',day:'numeric',month:'short',year:'numeric'})
 const percent=n=>n==null?'—':(n*100).toLocaleString('en-US',{maximumFractionDigits:1})+'%'
 const integer=n=>n.toLocaleString('en-US',{maximumFractionDigits:1}),usd=n=>'USD '+price(n)
 const select=node('repo'),picker=node('when'),freq=node('freq'),artwork=node('series')
 const dims=[['tier','dimTier','All tiers','Tier '],['area','dimArea','All areas',''],['executor','dimExecutor','All executors','']]
 let anchor,all,chosen,asOf,demo,current,summary,values=[],cursor=-1,live=false,frame=0
 const text=(id,s)=>node(id).textContent=s
 const add=(parent,tag,value)=>{const child=document.createElement(tag);child.textContent=value;parent.appendChild(child);return child}
 function setSource(rows,date,isDemo){
  all=rows;asOf=date;demo=isDemo
  select.replaceChildren(new Option('All repositories',''),...[...new Set(all.map(x=>x.repo))].sort().map(s=>new Option(s,s)))
  for(const [k,id,label,prefix] of dims){
   const values=[...new Set(all.map(x=>x[k]).filter(Boolean))].sort()
   node(id).replaceChildren(new Option(label,''),...values.map(v=>new Option(prefix+v,v)));node(id).hidden=values.length<2
  }
  text('sourceText',(demo?'Simulated data':all===data?'Synced source':'Local file')+'  /  As of '+dateText(asOf))
  freq.value='month';picker.max=asOf;picker.min=all[0].date
  let last=R.history(all,'month',asOf)
  if(!last.length)throw Error('There are no changes up to the cutoff date.')
  current=demo?last.filter(x=>x.state==='Closed').at(-1)||last.at(-1):last.at(-1)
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
  text('cursor',row.label+'   ·   '+usd(row.cost)+'   ·   '+row.count+(row.count===1?' change':' changes'))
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
  chosen=all.filter(r=>(!select.value||r.repo===select.value)&&dims.every(([k,id])=>!node(id).value||r[k]===node(id).value))
  const lastClosed=R.history(chosen,freq.value,asOf).filter(p=>p.state==='Closed').at(-1)
  node('closed').disabled=!lastClosed||lastClosed.start===current.start
  node('closed').onclick=()=>{if(lastClosed){current=lastClosed;anchor=current.end;refresh()}}
  const s=summary=R.report(chosen,current,asOf),prior=R.prev(current),before=R.report(chosen,prior,asOf)
  const value=s.costPerChangeUSD
  picker.value=anchor
  text('range',dateText(s.start)+' – '+dateText(s.end))
  node('prior').disabled=prior.end<all[0].date
  node('after').disabled=current.end>=asOf
  text('unit',value===null?(s.pending?'Pending':s.produced?'No deliveries':'No data'):usd(value))
  let comparison=s.state
  if(value!==null&&before.costPerChangeUSD>0&&s.state==='Closed'){
   const delta=value/before.costPerChangeUSD-1
   comparison=(delta>0?'+':'')+percent(delta)+' vs. the previous period'
  }
  text('compare',comparison)
  text('basis',s.produced?integer(s.produced)+' changes produced · '+integer(s.tokens)+' tokens · '+usd(s.costUSD)+' in total.':'This period has no records. Try another date or repository.')
  node('numbers').replaceChildren()
  for(const [name,v] of [['Yield',percent(s.yield)],['Intensity',s.intensityUSD==null?'—':usd(s.intensityUSD)],['Median latency',s.medianMin==null?'—':integer(s.medianMin)+' min'],['Overhead',s.overhead==null?'—':price(s.overhead)+'×'],['Kept deliveries',s.produced?integer(s.kept):'—']]){
   const d=add(node('numbers'),'div','');add(d,'span',name);add(d,'strong',v)
  }
  text('complete',s.state+' · '+s.kept+' kept, '+s.discarded+' discarded and '+s.pending+' pending.'+(s.pending?' The unit cost is published once the 30-day results are in.':'')+(s.end>asOf?' Data through '+dateText(asOf)+'.':''))
  values=buildSeries(chosen,current,asOf,R)
  artwork.setAttribute('aria-valuemax',values.length)
  text('step',s.kind==='year'?'By month':s.kind==='quarter'?'By 7-day interval':'By day')
  node('rows').replaceChildren()
  for(let i=0;i<values.length;i++){
   const v=values[i],tr=add(node('rows'),'tr','')
   for(const cell of [dateText(v.start)+(v.start===v.end?'':' – '+dateText(v.end)),integer(v.count),integer(v.tokens),price(v.cost)])add(tr,'td',cell)
   tr.onpointerenter=()=>point(i);tr.onclick=()=>point(i)
  }
  const costly=chosen.filter(r=>r.title&&r.date>=s.start&&r.date<=s.end&&r.date<=asOf&&r.status!=='discarded').sort((a,b)=>(b.direct_usd+b.coordination_usd)-(a.direct_usd+a.coordination_usd)).slice(0,8)
  node('costly').hidden=!costly.length;node('costlyRows').replaceChildren()
  for(const r of costly){const tr=add(node('costlyRows'),'tr','');for(const cell of [r.id.replace(/^pr-/,'#'),r.title,[r.tier&&'Tier '+r.tier,r.area].filter(Boolean).join(' · ')||'—',usd(r.direct_usd+r.coordination_usd),r.why||'—'])add(tr,'td',cell)}
  point(values.findIndex(x=>x.cost===Math.max(...values.map(v=>v.cost))));reveal()
 }
 artwork.onpointermove=e=>{const b=artwork.getBoundingClientRect(),w=artwork.width/2;point(Math.floor(((e.clientX-b.left)*w/b.width-48)/(w-80)*values.length))}
 artwork.onclick=artwork.onpointermove
 artwork.onkeydown=e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();point(e.key==='Home'?0:e.key==='End'?values.length-1:cursor+(e.key==='ArrowLeft'?-1:1))}}
 node('prior').onclick=()=>{current=R.prev(current);anchor=current.end;refresh()};node('after').onclick=()=>{current=R.next(current);anchor=current.end>asOf?asOf:current.end;refresh()}
 picker.onchange=()=>{if(picker.value&&picker.validity.valid){anchor=picker.value;current=R.period(anchor,freq.value);refresh()}else picker.value=anchor}
 freq.onchange=()=>{anchor=picker.value;current=R.period(anchor,freq.value);refresh()}
 select.onchange=refresh
 for(const [,id] of dims)node(id).onchange=refresh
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
 const services=[['GitHub','PRs and reviews'],['GitHub Actions','CI runs'],['Codex','Usage and costs'],['Claude Code','Usage and costs'],['OpenTelemetry','Traces'],['Apache DevLake','History'],['Grafana','Visualization']]
 const sources=services.map(([a,b])=>line('providers',a,a,b,true))
 const periods=Object.entries(R.frequencies).map(([k,v])=>line('dates',k,v,'',k!=='split-week'))
 const summaryLine=()=>{
  const n=sources.filter(x=>x.checked).length,m=periods.filter(x=>x.checked).length
  return 'Simulation · '+n+(n===1?' service':' services')+' · '+m+(m===1?' frequency':' frequencies')
 }
 const update=()=>{
  for(const box of periods)box.parentElement.lastChild.textContent=dateText(R.next(R.period(asOf,box.value)).start)
  text('selection',summaryLine()+'. Selections last until the page reloads.')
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
  text('scheduleNote',summaryLine()+' · Edit');node('scheduleNote').hidden=false;setup.close()
 }

 node('choose').onclick=()=>{setup.close();node('file').click()}
 node('file').onchange=async e=>{
  const f=e.target.files[0];if(!f)return
  try{
   if(f.size>24000000)throw Error('The file is larger than 24 MB.')
   const rows=R.parse(await f.text())
   if(rows.at(-1).date>R.today())throw Error('The source contains future dates.')
   setSource(rows,R.today(),false);text('errors','')
  }catch(err){text('errors','The file was not imported. '+err.message)}
  e.target.value=''
 }
 node('template').onclick=()=>download('Yamazumi-sample.csv',R.csv(R.demo('2026-12-20').slice(-500)))
 function reset(){setSource(data,embedded?embedded.asOf:'2026-12-20',!embedded||embedded.demo===true);text('errors','')}
 node('demo').onclick=reset
 node('print').onclick=()=>{cancelAnimationFrame(frame);paint(1);window.print()}
 node('download').onclick=()=>{
  const r=summary
  const totals=[...Object.keys(r),'repo','simulated'].join(',')+'\n'+[...Object.values(r),select.value||'all',demo].join(',')
  download('Yamazumi-'+r.kind+'-'+r.start+'.csv',totals+'\n')
 }
 node('docpeak').style.backgroundImage='url("'+img.src+'")'
 node('exampleFile').onclick=()=>download('Yamazumi-sample.csv',node('exampleText').textContent+'\n')
 for(const btn of elements('.snippet button')){
  btn.onclick=async()=>{
   const pre=btn.previousElementSibling
   try{await navigator.clipboard.writeText(pre.textContent);btn.textContent='Copied'}
   catch{const area=document.createRange();area.selectNodeContents(pre);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(area);btn.textContent='Text selected'}
   setTimeout(()=>btn.textContent='Copy',2100)
  }
 }

 function route(){
  const path=location.hash,docs=['#docs','#docs-install','#docs-data','#docs-env','#docs-repo'].includes(path)
  if(setup.open)setup.close()
  node('docs').hidden=!docs
  elements('#docs aside a').forEach(a=>a.hash===path?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'))
  document.title=docs?'Documentation · Yamazumi':path==='#reports'?'Delivery report · Yamazumi':'Yamazumi · The cost of an AI-assisted change'

  live=location.hash==='#reports';home.hidden=live||docs;panel.hidden=!live
  document.body.classList.toggle('reporting',live)
  topbar.querySelector('nav').hidden=live||docs;topbar.querySelector('.menu').hidden=live||docs;node('homeBack').hidden=!live&&!docs
  foot.hidden=live||docs
  if(live){window.scrollTo({top:0,behavior:'instant'});refresh()}
  else if(docs&&path!=='#docs')node(path.slice(1)).scrollIntoView({block:'start'})
  else if(docs||location.hash==='#top')window.scrollTo({top:0,behavior:'instant'})
 }
 window.addEventListener('hashchange',route);window.addEventListener('resize',()=>paint(1))
 reset();route();document.fonts.ready.then(()=>paint(1)).catch(()=>text('cursor','See the table for details.'))
}
activateDashboard()
