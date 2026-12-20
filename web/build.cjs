const fs=require('fs'),read=p=>fs.readFileSync(p,'utf8'),b64=p=>fs.readFileSync(p).toString('base64')
let doc=read('landing.src')
const FONTS=[['Ship','ShipporiMincho-Regular'],['Plus','MPLUS1p-Regular'],['Mid','MPLUS1p-Medium']].map(([id,name])=>'@font-face{font-family:'+id+';src:url(data:font/ttf;base64,'+b64('assets/'+name+'.ttf')+') format("truetype");font-weight:400;font-display:swap}').join('\n')
const INPUTS=[['cost','Direct cost per change',5,500,.01,'USD'],['extra','Additional coordination',20,300,1,'%'],['yield','Yield',80,100,1,'%']].map(([id,label,v,max,step,unit])=>`<div class="inputrow"><label for="${id}">${label}</label><div class="number"><input type="number" inputmode="decimal" required min="0" max="${max}" step="${step}" id="${id}" value="${v}" aria-label="${label} in ${unit}">${unit}</div></div><input type="range" aria-label="Adjust ${label.toLowerCase()} in ${unit}" min="0" max="${max}" step="${step}" value="${v}" id="${id}Range">`).join('')
const params={FONTS,INPUTS,ICON:'data:image/svg+xml;base64,'+b64('assets/favicon.svg'),LOGO:read('assets/logo-claro.svg'),ARROW:'<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" class="arrow" aria-hidden="true"><path d="M1.6 10h16M10.5 3l7 7-7 7"/></svg>',IMAGE:'data:image/webp;base64,'+b64('assets/mtn.webp'),ART:read('art.js'),JS:read('main.js'),LICENSES:read('assets/Shippori-OFL.txt')+'\n'+read('assets/MPLUS-OFL.txt')}
doc=doc.replace('</style>',read('dashboard.css')+'</style>')
.replace('<a href="#faq">FAQ</a>','<a href="#reports">Reports</a><a href="#docs">Docs</a>')
.replace('</nav></header>','</nav><a href="#top" id="homeBack" hidden>← Back to home</a></header>')
.replace('href="#calculator">Calculate the cost','href="#reports">View reports')
.replace('</main>','</main>'+read('dashboard.part')+read('docs.part'))
.replace('<section class="section wrap" id="faq">',`<section class="wrap reveal" id="panelJump"><div><p>Delivery reports</p><h2>When did the cost go up?</h2><a class="btn" href="#reports">Explore the report %%ARROW%%</a></div><div class="vista" aria-hidden="true"></div></section><section class="section wrap" id="faq">`)
.replace('</p></div>\n<div class="questions">',`</p><svg aria-hidden="true" class="guidepath" viewBox="0 0 320 110" fill="none"><path pathLength="1" stroke="#151B46" stroke-width="1.5" d="M1 104L75 66L107 71L168 16L213 54L233 52L319 104"/><circle r="5" fill="#ED4824" cx="168" cy="16"/></svg></div>\n<div class="questions">`)
.replace('%%JS%%',`%%JS%%
const ridgeImage=document.querySelector('.vista');ridgeImage.style.backgroundImage='url("'+img.src+'")'
const guideDot=document.querySelector('.guidepath circle')
elements('.questions details').forEach((el,i)=>el.addEventListener('toggle',()=>{
 if(el.open&&guideDot){
 const [x,y]=[[168,16],[75,66],[213,54],[107,71],[233,52]][i]
 guideDot.style.cx=x+'px';guideDot.style.cy=y+'px'
 }
}))
${read('engine.cjs')}
${read('series.cjs')}
${read('profile.js')}
${read('dashboard.js')}`)
doc=doc.replace(/%%([A-Z]+)%%/g,(_,key)=>params[key])
if(doc.includes('%%')||!doc.includes('guidepath" viewBox'))throw Error('missing elements')
fs.writeFileSync('Yamazumi.html',doc)
