// AI vocal separation worker: Spleeter 2-stems U-Net (deezer/spleeter, MIT) run with ONNX Runtime Web.
// Input: stereo audio at 44.1 kHz. Output: the vocal stem, sample-aligned with the input. backing = mix - vocal.
'use strict';
const N=4096, HOP=1024, F=1024, T=512, EPS=1e-10;
let base=self.location.href.replace(/[^/]*$/,'');   // overridden by the page's init message when the worker runs from a blob: URL
let session=null, sessionP=null;
const MODEL_PARTS=[['/_blob/61c69f3763cd8eb3512cbf804c47021b','vendor/spleeter2stems_fp16_part1.zip'],['/_blob/35a739aa2144695736e5f6895b0fcaf5','vendor/spleeter2stems_fp16_part2.zip']];

// first entry of a zip file (stored, or deflated via DecompressionStream)
async function unzipSingle(z){
  const dv=new DataView(z.buffer, z.byteOffset, z.byteLength);
  if(dv.getUint32(0,true)!==0x04034b50) throw new Error('not a zip file');
  const method=dv.getUint16(8,true), csize=dv.getUint32(18,true), nlen=dv.getUint16(26,true), elen=dv.getUint16(28,true);
  const start=30+nlen+elen; const data=z.subarray(start, start+csize);
  if(method===0) return data;
  if(method!==8) throw new Error('unsupported zip method '+method);
  const ds=new DecompressionStream('deflate-raw'); const out=await new Response(new Blob([data]).stream().pipeThrough(ds)).arrayBuffer(); return new Uint8Array(out);
}

// Files are fetched as text/bytes and handed over as blob: URLs, so the host's MIME types cannot block a script or module.
async function blobUrlOf(url, type){ const r=await fetch(url); if(!r.ok) throw new Error('download failed '+r.status+' '+url); return URL.createObjectURL(new Blob([await r.arrayBuffer()],{type})); }

function loadSession(){
  if(sessionP) return sessionP;
  sessionP=(async()=>{
    postMessage({type:'status', text:'downloading runtime…'});
    importScripts(await blobUrlOf(base+'vendor/ort.min.js','text/javascript'));
    ort.env.wasm.wasmPaths={ mjs: await blobUrlOf(base+'vendor/ort-wasm-simd-threaded.mjs','text/javascript'), wasm: base+'vendor/ort-wasm-simd-threaded.wasm' };
    ort.env.wasm.numThreads=1;       // no cross-origin isolation in the artifact frame, so single thread
    ort.env.wasm.proxy=false;
    ort.env.logLevel='error';
    const t0=performance.now();
    // The ONNX model (39 MB) travels as two uncompressed zip assets of the artifact; locally the same zips sit in vendor/.
    const parts=await Promise.all(MODEL_PARTS.map(async (urls)=>{ let lastErr; for(const u of urls){ try{ const r=await fetch(new URL(u,base).href); if(!r.ok) throw new Error('HTTP '+r.status); return await unzipSingle(new Uint8Array(await r.arrayBuffer())); }catch(e){ lastErr=e; } } throw new Error('model download failed: '+(lastErr&&lastErr.message)); }));
    const bytes=new Uint8Array(parts[0].length+parts[1].length); bytes.set(parts[0],0); bytes.set(parts[1],parts[0].length);
    postMessage({type:'status', text:'downloading model…'});
    session=await ort.InferenceSession.create(bytes,{executionProviders:['wasm'], graphOptimizationLevel:'all'});
    postMessage({type:'ready', ms:Math.round(performance.now()-t0)});
    return session;
  })();
  sessionP.catch(()=>{ sessionP=null; });
  return sessionP;
}

// radix-2 complex FFT, in place
class FFT{
  constructor(n){ this.n=n; this.rev=new Uint32Array(n); let bits=Math.log2(n)|0; for(let i=0;i<n;i++){ let r=0,x=i; for(let b=0;b<bits;b++){ r=(r<<1)|(x&1); x>>=1; } this.rev[i]=r; }
    this.cos=new Float32Array(n/2); this.sin=new Float32Array(n/2); for(let i=0;i<n/2;i++){ this.cos[i]=Math.cos(2*Math.PI*i/n); this.sin[i]=Math.sin(2*Math.PI*i/n); } }
  transform(re,im,inverse){ const n=this.n, rev=this.rev; for(let i=0;i<n;i++){ const j=rev[i]; if(j>i){ let t=re[i]; re[i]=re[j]; re[j]=t; t=im[i]; im[i]=im[j]; im[j]=t; } }
    const cs=this.cos, sn=this.sin; const sgn=inverse?1:-1;
    for(let size=2; size<=n; size<<=1){ const half=size>>1, step=n/size;
      for(let i=0;i<n;i+=size){ for(let j=0,k=0;j<half;j++,k+=step){ const wr=cs[k], wi=sgn*sn[k]; const a=i+j, b=a+half; const tr=re[b]*wr-im[b]*wi, ti=re[b]*wi+im[b]*wr; re[b]=re[a]-tr; im[b]=im[a]-ti; re[a]+=tr; im[a]+=ti; } } }
    if(inverse){ const s=1/n; for(let i=0;i<n;i++){ re[i]*=s; im[i]*=s; } } }
}
const fft=new FFT(N);
const win=new Float32Array(N); for(let i=0;i<N;i++) win[i]=0.5-0.5*Math.cos(2*Math.PI*i/N);   // periodic Hann, as Spleeter

async function separate(L, R, id){
  const sess=await loadSession();
  const len=L.length, pad=N-HOP;
  const padded=len+pad; const nFrames=Math.ceil(padded/HOP);          // frames start at i*HOP over the front-padded signal
  const total=nFrames*HOP+N;
  const src=[new Float32Array(total), new Float32Array(total)]; src[0].set(L,pad); src[1].set(R,pad);
  const outV=[new Float32Array(total), new Float32Array(total)];
  const norm=new Float32Array(total);
  const re=new Float32Array(N), im=new Float32Array(N);
  const nPatch=Math.ceil(nFrames/T);
  const specRe=[new Float32Array(T*(F+1025)), new Float32Array(T*(F+1025))];   // full 2049 bins per frame
  const specIm=[new Float32Array(T*(F+1025)), new Float32Array(T*(F+1025))];
  const inp=new Float32Array(2*T*F);
  const t0=performance.now();
  for(let pI=0;pI<nPatch;pI++){
    const f0=pI*T, fCount=Math.min(T, nFrames-f0);
    inp.fill(0);
    for(let c=0;c<2;c++){ const s=src[c];
      for(let t=0;t<fCount;t++){ const off=(f0+t)*HOP;
        for(let n=0;n<N;n++){ re[n]=s[off+n]*win[n]; im[n]=0; }
        fft.transform(re,im,false);
        const sb=t*2049; specRe[c].set(re.subarray(0,2049), sb); specIm[c].set(im.subarray(0,2049), sb);
        const ib=c*T*F+t*F; for(let k=0;k<F;k++){ inp[ib+k]=Math.sqrt(re[k]*re[k]+im[k]*im[k]); }
      } }
    const res=await sess.run({mix:new ort.Tensor('float32',inp,[1,2,T,F])});
    const v=res.vocals_mag.data, a=res.accomp_mag.data;
    for(let c=0;c<2;c++){
      for(let t=0;t<fCount;t++){ const sb=t*2049, ib=c*T*F+t*F;
        for(let k=0;k<F;k++){ const vv=v[ib+k]*v[ib+k], aa=a[ib+k]*a[ib+k]; const m=(vv+EPS*0.5)/(vv+aa+EPS); re[k]=specRe[c][sb+k]*m; im[k]=specIm[c][sb+k]*m; }
        for(let k=F;k<=2048;k++){ re[k]=0; im[k]=0; }            // above 11 kHz nothing is credited to the voice
        for(let k=1;k<2048;k++){ re[N-k]=re[k]; im[N-k]=-im[k]; } im[0]=0; im[2048]=0;
        fft.transform(re,im,true);
        const off=(f0+t)*HOP, o=outV[c];
        for(let n=0;n<N;n++) o[off+n]+=re[n]*win[n];
        if(c===0) for(let n=0;n<N;n++) norm[off+n]+=win[n]*win[n];
      } }
    postMessage({type:'progress', id, done:pI+1, total:nPatch, ms:Math.round(performance.now()-t0)});
  }
  const VL=new Float32Array(len), VR=new Float32Array(len);
  for(let i=0;i<len;i++){ const d=norm[i+pad]; const g=d>1e-3?1/d:0; VL[i]=outV[0][i+pad]*g; VR[i]=outV[1][i+pad]*g; }
  postMessage({type:'stems', id, VL, VR, ms:Math.round(performance.now()-t0)}, [VL.buffer, VR.buffer]);
}

self.onmessage=async(e)=>{
  const m=e.data;
  try{
    if(m.type==='init'){ if(m.base) base=m.base; await loadSession(); }
    else if(m.type==='separate'){ await separate(m.L, m.R, m.id); }
  }catch(err){ postMessage({type:'error', id:m.id, message:String(err&&err.message||err)}); }
};
