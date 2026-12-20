function profile(ctx,series,u=1,active=-1,compact=false){
 const c=ctx,w=compact?560:900,h=350,y0=285,base='#151B46',warm='#ED4824'
 const top=Math.max(0,...series.map(s=>s.cost)),axis=top||1
 const slot=(w-80)/series.length,bw=Math.min(58,slot*.69)
 const X=i=>48+slot*(i+.5)
 const Y=i=>y0-225*series[i].cost/axis
 const max=series.findIndex(a=>a.cost===top)
 const line=(x,y,a,b,color,l=1)=>{c.strokeStyle=color;c.lineWidth=l;c.beginPath();c.moveTo(x,y);c.lineTo(a,b);c.stroke()}
 function txt(t,x,y,align='center',color='#535974'){c.fillStyle=color;c.textAlign=align;c.font=(compact?17:14)+'px Plus';c.fillText(t,x,y)}
 const number=n=>n>=1e6?+(n/1e6).toFixed(1)+'M':n>=1000?+(n/1e3).toFixed(1)+'k':n===0?'0':(+n.toFixed(n<10?2:1)).toLocaleString('es-AR')
 c.save();c.fillStyle='#FAF9F4';c.fillRect(0,0,w,h)
 for(let i=0;i<=2;i++){
  const y=y0-i*112.5;line(48,y,w-32,y,'#d6d6d7');txt(number(axis*i/2),37,y+5,'right')
 }
 const stride=Math.ceil(series.length/(compact?4:7))
 for(let i=0;i<series.length;i+=stride)txt(series[i].key,X(i),320)
 if((series.length-1)%stride>=stride*.7)txt(series.at(-1).key,X(series.length-1),320)
 const progress=Math.max(0,Math.min(1,u))
 for(let i=0;i<series.length;i++){
  const y=Y(i),height=(y0-y)*progress
  if(height<=0)continue
  c.fillStyle=i===max?warm:active===i||active===max?base:'#7B809C'
  c.beginPath();c.roundRect(X(i)-bw/2,y0-height,bw,height,[Math.min(2,height/2),Math.min(2,height/2),0,0]);c.fill()
 }
 if(top>0){
  const x=X(max),y=y0-(y0-Y(max))*progress
  c.globalAlpha=progress
  txt('USD '+(top<10000?top.toLocaleString('es-AR',{minimumFractionDigits:2,maximumFractionDigits:2}):number(top)),Math.max(84,Math.min(x,w-72)),y-19,'center','#AB321A')
 }
 if(active>=0&&active<series.length&&max!==active){
  const x=X(active),y=Y(active)
  line(x-bw/2,y0+5,x+bw/2,y0+5,base,2)

 }
 c.restore()
 return max
}
