import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, deflateSync } from 'node:zlib';

const signature = Buffer.from([137,80,78,71,13,10,26,10]);
const channels = {0:1,2:3,3:1,4:2,6:4};
const crcTable = new Uint32Array(256);
for (let i=0;i<256;i++) {
  let v=i;
  for (let j=0;j<8;j++) v=(v>>>1)^((v&1)?0xedb88320:0);
  crcTable[i]=v;
}
function crc(bytes) {
  let v=0xffffffff;
  for (const b of bytes) v=crcTable[(v^b)&255]^(v>>>8);
  return (v^0xffffffff)>>>0;
}
function chunk(name,data) {
  const b=Buffer.alloc(data.length+12);
  b.writeUInt32BE(data.length); b.write(name,4); b.set(data,8);
  b.writeUInt32BE(crc(b.subarray(4,-4)),b.length-4);
  return b;
}
function predictor(t,a,b,c) {
  if(t===0) return 0;
  if(t===1) return a;
  if(t===2) return b;
  if(t===3) return (a+b)>>>1;
  const p=a+b-c, da=Math.abs(p-a), db=Math.abs(p-b), dc=Math.abs(p-c);
  return da<=db&&da<=dc?a:db<=dc?b:c;
}
function decode(file) {
  if(!file.subarray(0,8).equals(signature)) throw Error('PNG signature');
  let w,h,ct,palette,alpha,ended=false;
  const parts=[];
  for(let at=8;at<file.length;) {
    if(at+12>file.length) throw Error('Truncated chunk');
    const n=file.readUInt32BE(at), end=at+12+n;
    if(end>file.length) throw Error('Chunk length');
    const name=file.toString('ascii',at+4,at+8), d=file.subarray(at+8,at+8+n);
    if(crc(file.subarray(at+4,at+8+n))!==file.readUInt32BE(at+8+n)) throw Error('CRC');
    if(name==='IHDR') {
      if(n!==13||d[8]!==8||!channels[d[9]]||d[10]||d[11]||d[12]) throw Error('Unsupported PNG');
      w=d.readUInt32BE(0); h=d.readUInt32BE(4); ct=d[9];
    } else if(name==='PLTE') palette=d;
    else if(name==='tRNS') alpha=d;
    else if(name==='IDAT') parts.push(d);
    else if(name==='IEND') {ended=true;break;}
    else if((file[at+4]&32)===0) throw Error('Unknown critical chunk');
    at=end;
  }
  if(!ended||!w||!h||!parts.length) throw Error('Incomplete PNG');
  const bpp=channels[ct], stride=w*bpp, size=h*(stride+1);
  if(!Number.isSafeInteger(size)||size>268435456) throw Error('Image too large');
  const raw=inflateSync(Buffer.concat(parts),{maxOutputLength:size+1});
  if(raw.length!==size) throw Error('Inflated size');
  const samples=Buffer.alloc(w*h*bpp);
  for(let y=0;y<h;y++) {
    const t=raw[y*(stride+1)];
    if(t>4) throw Error('Filter');
    for(let x=0;x<stride;x++) {
      const i=y*stride+x;
      samples[i]=raw[y*(stride+1)+1+x]+predictor(t,x>=bpp?samples[i-bpp]:0,y?samples[i-stride]:0,y&&x>=bpp?samples[i-stride-bpp]:0);
    }
  }
  const rgba=Buffer.alloc(w*h*4);
  for(let i=0;i<w*h;i++) {
    const s=i*bpp,d=i*4;
    let r,g,b,a=255;
    if(ct===6) {r=samples[s];g=samples[s+1];b=samples[s+2];a=samples[s+3];}
    else if(ct===2) {
      r=samples[s];g=samples[s+1];b=samples[s+2];
      if(alpha&&r===alpha.readUInt16BE(0)&&g===alpha.readUInt16BE(2)&&b===alpha.readUInt16BE(4)) a=0;
    } else if(ct===3) {
      const p=samples[s];
      if(!palette||p*3+2>=palette.length) throw Error('Palette index');
      r=palette[p*3];g=palette[p*3+1];b=palette[p*3+2];
      if(alpha&&p<alpha.length) a=alpha[p];
    } else {
      r=g=b=samples[s];
      if(ct===4) a=samples[s+1];
      else if(alpha&&r===alpha.readUInt16BE(0)) a=0;
    }
    rgba[d]=r;rgba[d+1]=g;rgba[d+2]=b;rgba[d+3]=a;
  }
  return {w,h,rgba};
}

// Explicit arithmetic keys keep palette ordering independent of native byte order.
const colour=(p,i)=>p[i]*16777216+p[i+1]*65536+p[i+2]*256+p[i+3];
function forms(p) {
  let grey=true,opaque=true,key=null,keyOK=true,many=false;
  const counts=new Map();
  for(let i=0;i<p.length;i+=4) {
    grey&&=p[i]===p[i+1]&&p[i]===p[i+2]; opaque&&=p[i+3]===255;
    if(p[i+3]!==255) {
      const rgb=p[i]*65536+p[i+1]*256+p[i+2];
      if(p[i+3]!==0||(key!==null&&key!==rgb)) keyOK=false;
      key=rgb;
    }
    if(!many) {
      const c=colour(p,i); counts.set(c,(counts.get(c)||0)+1);
      if(counts.size>256) {many=true;counts.clear();}
    }
  }
  if(keyOK&&key!==null) for(let i=0;i<p.length;i+=4) {
    if(p[i+3]===255&&p[i]*65536+p[i+1]*256+p[i+2]===key) {keyOK=false;break;}
  }
  const result=[];
  if(!many) for(const order of ['frequency','luminance']) {
    const entries=[...counts].map(([c,n])=>({c,n,r:Math.floor(c/16777216),g:(c>>>16)&255,b:(c>>>8)&255,a:c&255}));
    entries.sort((a,b)=>(a.a===255)-(b.a===255)||(a.a!==255?a.a-b.a:0)||(order==='frequency'?b.n-a.n:299*(a.r-b.r)+587*(a.g-b.g)+114*(a.b-b.b))||a.c-b.c);
    const index=new Map(),plte=Buffer.alloc(entries.length*3);let last=0;
    entries.forEach((e,i)=>{index.set(e.c,i);plte.set([e.r,e.g,e.b],i*3);if(e.a!==255)last=i+1;});
    const data=Buffer.alloc(p.length/4);
    for(let i=0;i<data.length;i++) data[i]=index.get(colour(p,i*4));
    result.push({ct:3,bpp:1,data,plte,trns:last?Buffer.from(entries.slice(0,last).map(e=>e.a)):null});
  }
  if(many||grey) {
    const keyed=!opaque&&keyOK&&key!==null;
    const ct=grey?(opaque||keyed?0:4):(opaque||keyed?2:6), bpp=channels[ct];
    const data=Buffer.alloc(p.length/4*bpp);
    for(let i=0,j=0;i<p.length;i+=4) {
      data[j++]=p[i];
      if(ct===2||ct===6) {data[j++]=p[i+1];data[j++]=p[i+2];}
      if(ct===4||ct===6) data[j++]=p[i+3];
    }
    const trns=keyed?(grey?Buffer.from([0,key&255]):Buffer.from([0,key>>>16,0,(key>>>8)&255,0,key&255])):null;
    result.push({ct,bpp,data,trns});
  }
  return result;
}

function variants(form,w,h) {
  const {data,bpp}=form, stride=w*bpp;
  // Average remains an adaptive option; the cheap fixed trials cover the
  // undifferenced, horizontal, vertical and edge-predicting alternatives.
  const modes=[0,1,2,4,'signed','pairs'];
  const outputs=modes.map(()=>Buffer.alloc(h*(stride+1)));
  const rows=Array.from({length:5},()=>Buffer.alloc(stride));
  const seen=new Uint32Array(65536);let stamp=0;
  for(let y=0;y<h;y++) {
    let bestSigned=Infinity,bestPairs=Infinity,si=0,pi=0;
    for(let t=0;t<5;t++) {
      let sum=0,pairs=0;stamp++;
      for(let x=0;x<stride;x++) {
        const i=y*stride+x;
        const v=(data[i]-predictor(t,x>=bpp?data[i-bpp]:0,y?data[i-stride]:0,y&&x>=bpp?data[i-stride-bpp]:0))&255;
        rows[t][x]=v;sum+=Math.min(v,256-v);
        if(x) {const pair=rows[t][x-1]*256+v;if(seen[pair]!==stamp){seen[pair]=stamp;pairs++;}}
      }
      if(sum<bestSigned){bestSigned=sum;si=t;}
      if(pairs<bestPairs){bestPairs=pairs;pi=t;}
    }
    for(let k=0;k<modes.length;k++) {
      const t=modes[k]==='signed'?si:modes[k]==='pairs'?pi:modes[k];
      const at=y*(stride+1); outputs[k][at]=t;outputs[k].set(rows[t],at+1);
    }
  }
  return outputs;
}
function encode({w,h,rgba}) {
  let winner=null;
  for(const form of forms(rgba)) {
    const extra=(form.plte?form.plte.length+12:0)+(form.trns?form.trns.length+12:0);
    const trials=variants(form,w,h).map((raw,index)=>{
      const z=deflateSync(raw,{level:6});
      return {raw,z,index,size:z.length+extra};
    });
    // Stable numeric ties and a fixed three-trial refinement budget make the
    // search reproducible. Keep level 6 whenever level 9 is larger.
    trials.sort((a,b)=>a.size-b.size||a.index-b.index);
    for(let i=0;i<trials.length;i++) {
      const t=trials[i];
      if(i<3) {
        const z=deflateSync(t.raw,{level:9});
        if(z.length<t.z.length){t.z=z;t.size=z.length+extra;}
      }
      if(!winner||t.size<winner.size) winner={form,z:t.z,size:t.size};
    }
  }
  const head=Buffer.alloc(13);head.writeUInt32BE(w);head.writeUInt32BE(h,4);head[8]=8;head[9]=winner.form.ct;
  const pieces=[signature,chunk('IHDR',head)];
  if(winner.form.plte) pieces.push(chunk('PLTE',winner.form.plte));
  if(winner.form.trns) pieces.push(chunk('tRNS',winner.form.trns));
  pieces.push(chunk('IDAT',winner.z),chunk('IEND',Buffer.alloc(0)));
  return Buffer.concat(pieces);
}
const input=process.env.MAKEFUN_INPUT_DIR??'/input';
const output=process.env.MAKEFUN_OUTPUT_DIR??'/output';
for(const id of readdirSync(input).sort()) {
  const result=encode(decode(readFileSync(join(input,id,'image.png'))));
  mkdirSync(join(output,id),{recursive:true});
  writeFileSync(join(output,id,'image.png'),result);
}
