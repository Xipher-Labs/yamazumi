function terrain(create,peak){
 const W=744,H=496,ink='#151B46',red='#ED4824',paper='#FAF9F4',muted='#535974';
 const cap=v=>Math.max(0,Math.min(1,v)),mix=(a,b,q)=>a+(b-a)*q,sm=t=>{t=cap(t);return t*t*(3-2*t)}
 const sample=create(W,H),sc=sample.getContext('2d')
 sc.drawImage(peak,0,0,W,H)
 const pixels=sc.getImageData(0,0,W,H).data
 let seed=2578
 const r=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
 const names=['Código','Verificación','Revisión','Entrega'],heights=[2,4,3,1],blocks=[]
 for(let col=0;col<4;col++)for(let j=0;j<heights[col];j++)blocks.push([col,j,114+col*133,340-j*80])
 const motes=[]
 for(let y=1;y<H;y+=3)for(let x=1;x<W;x+=3){
  const strength=1-pixels[4*(y*W+x)+1]/255
  if(r()>strength*.96||strength<.08)continue
  let choose=cap(.78*x/W+.22*r()),b=blocks[Math.floor(choose*10)]
  motes.push([x,y,b[2]+r()*115,b[3]+r()*62,(r()-.5)*65,r()*64+18,r()*.24,strength])
 }
 function rect(c,x,y,w,h,f,a=1,rad=0){
  if(a<=0)return;c.globalAlpha=cap(a);c.fillStyle=f
  if(rad){c.beginPath();c.roundRect(x,y,w,h,rad);c.fill()}else c.fillRect(x,y,w,h)
 }
 function print(c,t,x,y,z,co,opacity,font='Plus'){
  if(opacity<=0)return
  c.globalAlpha=cap(opacity);c.textAlign='center';c.font=z+'px '+font;c.fillStyle=co;c.fillText(t,x,y)
 }
 function frame(c,u,entrance=1,focus=-1,mobile=false,hover=0){
  c.save()
  const e=sm((entrance-.10)/.83)
  const dissolve=sm((u-.025)/.28),build=sm((u-.63)/.35)
  if(u<.32){
   c.save();c.globalAlpha=e*(1-dissolve)
   c.globalCompositeOperation='multiply'
   c.drawImage(peak,0,0,W,H);c.restore()
  }
  if(u<.24&&entrance<1){
    const a=sm(entrance/.8)*(1-sm((entrance-.66)/.34))*(1-sm(u/.24))
    const points=[[18,318],[76,271],[147,232],[190,224],[281,175],[327,130],[365,116],[404,77],[452,118],[542,169],[604,211],[660,266],[727,296]]
    c.save();c.lineWidth=1.35;c.strokeStyle='#ED4824';c.lineJoin='round';c.lineCap='round';c.globalAlpha=a
    c.beginPath()
    for(let i=0;i<points.length;i++){
     const [x,y]=points[i]
     const limit=18+709*sm(entrance/.95)
     if(i&&x>limit){const [px,py]=points[i-1];c.lineTo(limit,mix(py,y,(limit-px)/(x-px)));break}
     c.lineTo(x,y)
    }
    c.stroke();c.restore()
  }
  if(u>.01&&u<.97){
   const vis=sm(u/.2)*(1-sm((u-.70)/.25))
   c.fillStyle=ink
   for(const m of motes){
    const k=sm((u-m[6]-.02)/.68),wave=4*k*(1-k)
    c.globalAlpha=vis*(.54+.44*m[7]);const size=2.15+.69*k
    c.fillRect(mix(m[0],m[2],k)+wave*m[4],mix(m[1],m[3],k)-wave*m[5],size,size)
   }
  }
  if(u>.56){
   for(const [col,h,x,y] of blocks){
    if(h===3)continue
    const a=sm((u-.58-h*.044-col*.018)/.205)
    rect(c,x,y+(1-a)*9,117,64,ink,a*(focus===-1||focus===col?1:.24),3)
   }
   for(let i=0;i<4;i++){
    const x=172.5+133*i,y=340-(heights[i]-1)*80
    const active=focus===i
    print(c,heights[i]*2+' min',x,y-21+(1-build)*8,mobile?26:21,active?'#AB321A':ink,build,'Mid')
    print(c,names[i],x,444,mobile?21:16,active?'#AB321A':muted,build,active?'Mid':'Plus')
   }
   print(c,'Ejemplo de un PR  ·  20 minutos',372,490,mobile?22:15,muted,build)
  }
  const k=sm((u-.12)/.79),sq=sm((entrance-.43)/.54)
  const cx=mix(404,305.5,k)+Math.sin(k*Math.PI)*24,cy=mix(31-6*hover,132,k)-Math.sin(k*Math.PI)*21-14*(1-sq)
  const width=mix(34,117,sm((u-.54)/.39)),height=mix(34,64,sm((u-.54)/.39))
  rect(c,cx-width/2,cy-height/2,width,height,red,sq*(focus===-1||focus===1?1:.32),2.4)
  if(u<.24&&!mobile){
   const a=sm((entrance-.52)/.48)*(1-sm(u/.24))
   for(let j=0;j<3;j++)print(c,'山積み'[j],669,96+j*26,18,ink,a,'Ship')
  }
  c.restore()
 }
 return frame
}
