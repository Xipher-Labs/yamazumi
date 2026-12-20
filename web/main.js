const $=selector=>document.querySelector(selector)
const elements=s=>[...document.querySelectorAll(s)]
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
const canvas=$('canvas'),img=$('#mountain'),toggle=$('.switch'),plot=$('.plot'),caption=$('.switch span')
const legend=['Código · 20 %','Verificación · 40 %','Revisión · 30 %','Entrega · 10 %']
const changeMenu=show=>{$('.menu').setAttribute('aria-expanded',show);$('#nav').classList.toggle('open',show)}
$('.menu').onclick=()=>changeMenu(!$('#nav').classList.contains('open'))
$('#nav').onclick=()=>changeMenu(false)
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#nav').classList.contains('open')){changeMenu(false);$('.menu').focus()}})
document.addEventListener('click',e=>{if(!e.target.closest('header'))changeMenu(false)})
if('IntersectionObserver' in window&&!reduced.matches){
 const obs=new IntersectionObserver(items=>{for(const x of items)if(x.isIntersecting){x.target.classList.add('in');obs.unobserve(x.target)}},{rootMargin:'0px 0px 32px 0px'})
 elements('.reveal').forEach(el=>obs.observe(el));document.body.classList.add('ready')
}
const price=n=>n.toLocaleString('es-AR',{minimumFractionDigits:2,maximumFractionDigits:2})
const inputs=['cost','extra','yield'].map(id=>$('#'+id))
function calculation(cost,extra,ratio){
 if(ratio===0)return ['Sin entregas','El yield es cero.','Sin cambios vigentes no se puede calcular un costo por entrega.']
 const f=1+extra/100,unit=f*cost/(ratio/100)
 return ['USD '+price(unit),price(f)+' × USD '+price(cost)+' ÷ '+price(ratio/100),cost===5&&extra===20&&ratio===80?'De 50 cambios producidos, 40 siguen vigentes a 30 días. El costo total fue de USD 300.':'La coordinación suma USD '+price(cost*extra/100)+' por cambio producido. El resultado reparte todo el gasto entre las entregas vigentes.']
}
function calculate(){
 const values=inputs.every(x=>x.value!==''&&x.validity.valid)?calculation(...inputs.map(x=>x.valueAsNumber)):['Revisá los valores','Completá los tres campos.','El costo admite de USD 0 a 500. La coordinación va de 0 a 300 % y el yield de 0 a 100 %.']
 ;['result','equation','context'].forEach((id,i)=>$('#'+id).textContent=values[i])
}
for(const n of inputs){
 const r=$('#'+n.id+'Range'),paint=()=>r.style.setProperty('--pos',(100*r.valueAsNumber/Number(r.max))+'%')
 n.oninput=()=>{n.setAttribute('aria-invalid',!n.validity.valid);if(n.validity.valid){r.value=n.value;paint()}calculate()}
 r.oninput=()=>{n.value=r.value;n.oninput()};paint()
}
$('#restore').onclick=()=>{inputs.forEach(n=>{n.value=n.defaultValue;n.oninput()})};calculate()
async function start(){
 await Promise.all([img.decode(),...['Plus','Mid','Ship'].map(f=>document.fonts.load('18px '+f))])
 const draw=terrain((w,h)=>{const el=document.createElement('canvas');el.width=w;el.height=h;return el},img)
 const c=canvas.getContext('2d');c.scale(2,2)
 const narrow=matchMedia('(max-width:820px)')
 let target=0,u=0,active=-1,hover=0,wanted=0,raf=0,last=0,first=performance.now()
 let timer=0,auto=true
 function cancelAuto(){auto=false;clearTimeout(timer)}
 function arm(){
  clearTimeout(timer)
  if(!auto||document.hidden||$('main').hidden)return
  if(reduced.matches){cancelAuto();target=1;update();wake();return}
  timer=setTimeout(()=>{
   if(document.hidden||$('main').hidden)return
   cancelAuto();target=1;active=-1;update();wake()
  },Math.max(850,2200-(performance.now()-first)))
 }
 const update=()=>{
  const selected=!!target
  plot.setAttribute('aria-pressed',selected);toggle.setAttribute('aria-pressed',selected)
  caption.textContent=selected?(active<0?'Volver al paisaje':legend[active]):'Ver datos'
  toggle.setAttribute('aria-label',selected?'Volver al paisaje':'Ver datos')
  $('.switch svg').innerHTML=selected&&active<0?'<path d="M1 15L8 4l9 11Z" fill="none" stroke="currentColor" stroke-width="1.5"/>':'<path d="M1 8h3v8H1zM7 1h3v15H7zM13 5h3v11h-3z"/>'
 }
 function step(now){
  raf=0
  let dt=Math.min(45,Math.max(1,now-last));last=now
  const intro=reduced.matches?1:Math.min(1,(now-first)/1350)
  u=reduced.matches?target:Math.max(0,Math.min(1,u+(target?1:-1)*dt/1150))
  hover=reduced.matches?0:hover+(wanted-hover)*(1-Math.exp(-dt/80))
  c.fillStyle='#FAF9F4';c.fillRect(0,0,744,496)
  draw(c,u,intro,u===1?active:-1,narrow.matches,hover)
  if(u!==target||intro<1||(!reduced.matches&&Math.abs(hover-wanted)>.005))wake()
 }
 function wake(){if(!raf)raf=requestAnimationFrame(step)}
 function select(i){if(i!==active){active=i;update();wake()}}
 function flip(){cancelAuto();target=1-target;active=-1;update();wake()}
 toggle.onclick=flip
 const column=e=>{
  const b=canvas.getBoundingClientRect(),x=(e.clientX-b.left)/b.width*744,y=(e.clientY-b.top)/b.height*496
  const i=Math.floor((x-106)/133)
  return i>=0&&i<=3&&y>=[235,65,150,310][i]&&y<461?i:-1
 }
 plot.onclick=e=>{
  const i=column(e)
  if(target&&u>.95&&i>=0&&e.detail!==0)select(i)
  else flip()
 }
 plot.onpointermove=e=>{if(e.pointerType==='mouse'&&u===1&&target)select(column(e))}
 plot.onpointerleave=e=>{if(e.pointerType==='mouse')select(-1)}
 plot.onkeydown=e=>{
  if(!target)return
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();select(active===-1?(e.key==='ArrowLeft'?3:0):(active+(e.key==='ArrowRight'?1:3))%4)}
  if(e.key==='Escape')flip()
 }
 for(const el of [plot,toggle]){
  el.onmouseenter=()=>{wanted=1;wake()};el.onmouseleave=()=>{wanted=0;wake()}
 }
 narrow.addEventListener('change',wake);reduced.addEventListener('change',wake)
 img.hidden=true;update();wake();arm()
 document.addEventListener('visibilitychange',arm)
 window.addEventListener('hashchange',()=>queueMicrotask(arm))
 reduced.addEventListener('change',arm)
}
start().catch(()=>{img.hidden=false;plot.disabled=true;toggle.hidden=true;$('#chartdesc').classList.remove('blind')})
