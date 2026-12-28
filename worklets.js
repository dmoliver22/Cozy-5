// WARP audio engines: crush (decimator), loop (the roll), pitch (shifter). Loaded as an AudioWorklet module.
class C extends AudioWorkletProcessor{static get parameterDescriptors(){return[{name:'rate',defaultValue:1,minValue:1,maxValue:64},{name:'bits',defaultValue:16,minValue:3,maxValue:16},{name:'drive',defaultValue:1,minValue:1,maxValue:40},{name:'mix',defaultValue:0,minValue:0,maxValue:1}]}
constructor(){super();this.ph=[0,0];this.h=[0,0]}
process(I,O,P){const i=I[0],o=O[0];if(!i||!i.length)return true;const pr=P.rate,pb=P.bits,pd=P.drive,pm=P.mix;
for(let c=0;c<o.length;c++){const x=i[Math.min(c,i.length-1)],y=o[c];let ph=this.ph[c],h=this.h[c];
for(let n=0;n<y.length;n++){const r=pr.length>1?pr[n]:pr[0],b=pb.length>1?pb[n]:pb[0],d=pd.length>1?pd[n]:pd[0],m=pm.length>1?pm[n]:pm[0];
ph+=1;if(ph>=r){ph-=r;let v=Math.tanh(x[n]*d)/Math.pow(d,.45);const lv=Math.pow(2,b-1);h=Math.round(v*lv)/lv}
y[n]=x[n]*(1-m)+h*m}this.ph[c]=ph;this.h[c]=h}return true}}registerProcessor('warp-crush',C)
// the roll: a 12 s ring of the track; on engage it loops [start, start+len) with a crossfade that reads the audio just before start, so the seam is silent.
// len and rate are live AudioParams: shrink len under the finger and the loop glides from a beat repeat into a pitched tone.
class L extends AudioWorkletProcessor{static get parameterDescriptors(){return[{name:'len',defaultValue:.5,minValue:.002,maxValue:4},{name:'rate',defaultValue:1,minValue:.25,maxValue:4}]}
constructor(){super();this.N=Math.round(sampleRate*12);this.b=[new Float32Array(this.N),new Float32Array(this.N)];this.on=false;this.st=0;this.p=0;
this.port.onmessage=e=>{const m=e.data;if(m.on){this.on=true;this.st=m.start;this.lenF=Math.max(64,m.len*sampleRate);this.p=((currentFrame-m.start)%this.lenF+this.lenF)%this.lenF;}else this.on=false;}}
rd(b,i){const N=this.N;const i0=Math.floor(i),f=i-i0;const a=b[((i0%N)+N)%N],c=b[(((i0+1)%N)+N)%N];return a+(c-a)*f}
process(I,O,P){const i=I[0],o=O[0],n=o[0].length;const len=Math.max(64,Math.min(P.len[0]*sampleRate,currentFrame-this.st-256)),rate=P.rate[0];const xf=Math.min(len*.4,sampleRate*.006);const st=this.st;
for(let k=0;k<n;k++){const w=currentFrame+k,wi=w%this.N;const prot=this.on&&w-st>=-xf-1&&w-st<len+1;   // never overwrite the region being looped
if(!prot)for(let c=0;c<2;c++)this.b[c][wi]=i&&i.length?i[Math.min(c,i.length-1)][k]:0;
if(!this.on){o[0][k]=0;o[1][k]=0;continue;}
let p=this.p;if(p>=len)p=p%len;const q=p>len-xf?(p-(len-xf))/xf:0;
for(let c=0;c<2;c++){const b=this.b[c];let v=this.rd(b,st+p);if(q>0)v=v*(1-q)+this.rd(b,st+p-len)*q;o[c][k]=v;}
p+=rate;if(p>=len)p-=len;this.p=p;}return true}}registerProcessor('warp-loop',L)
// pitch shifter: two crossfaded taps on a delay line, window-sized sawtooth sweep
class S extends AudioWorkletProcessor{static get parameterDescriptors(){return[{name:'semis',defaultValue:0,minValue:-24,maxValue:24},{name:'win',defaultValue:.07,minValue:.02,maxValue:.2},{name:'mix',defaultValue:0,minValue:0,maxValue:1}]}
constructor(){super();this.N=16384;this.b=[new Float32Array(this.N),new Float32Array(this.N)];this.w=0;this.ph=0}
rd(b,i){const N=this.N;const i0=Math.floor(i),f=i-i0;const a=b[((i0%N)+N)%N],c=b[(((i0+1)%N)+N)%N];return a+(c-a)*f}
process(I,O,P){const i=I[0],o=O[0];if(!i||!i.length)return true;const n=o[0].length;const W=P.win[0]*sampleRate;const ratio=Math.pow(2,P.semis[0]/12);const inc=(1-ratio)/W;const mix=P.mix[0];
for(let k=0;k<n;k++){for(let c=0;c<2;c++)this.b[c][this.w]=i[Math.min(c,i.length-1)][k];
this.ph+=inc;this.ph-=Math.floor(this.ph);const p1=this.ph,p2=(this.ph+.5)%1;const g1=Math.sin(Math.PI*p1),g2=Math.sin(Math.PI*p2);
for(let c=0;c<2;c++){const b=this.b[c];const v=g1*this.rd(b,this.w-p1*W)+g2*this.rd(b,this.w-p2*W);const x=i[Math.min(c,i.length-1)][k];o[c][k]=x*(1-mix)+v*mix;}
this.w=(this.w+1)%this.N;}return true}}registerProcessor('warp-pitch',S)
