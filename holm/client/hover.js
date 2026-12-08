// Opt-in hover-path experiment. Never sends a request for an individual sample.
// Samples use scene coordinates from Excalidraw, not potentially zoomed DOM pixels.
import {encode,decode} from './transport.js';
const valid=p=>p?.button==='up' && p.pointer?.tool==='pointer' && Number.isFinite(p.pointer.x) && Number.isFinite(p.pointer.y);
const validTrail=(trail,x,y)=>{
  if(!Array.isArray(trail)||!trail.length||trail.length>10)return false;
  let prev=-1;
  for(const s of trail){if(!Array.isArray(s)||s.length!==3||!Number.isSafeInteger(s[0])||s[0]<=prev||!Number.isFinite(s[1])||!Number.isFinite(s[2]))return false;prev=s[0];}
  const last=trail.at(-1);return last[1]===x&&last[2]===y&&last[0]-trail[0][0]<=320;
};
const validHoverPath=(path,p)=>Array.isArray(path)&&path.length>=2&&path.length<=10&&path.every((s,i)=>Array.isArray(s)&&s.length===3&&s.every(Number.isFinite)&&s[0]>=0&&s[0]<=320&&(i?s[0]>=path[i-1][0]:s[0]===0))&&path.at(-1)[1]===p.pointer.x&&path.at(-1)[2]===p.pointer.y;
const trailPath=p=>validTrail(p.pointer?.trail,p.pointer.x,p.pointer.y)?p.pointer.trail.map(([t,x,y],_,a)=>[t-a[0][0],x,y]):null;
const bendPath=(path,prior)=>{
  const end=path.at(-1);if(!prior)return null;
  const dx=end[1]-prior.x,dy=end[2]-prior.y,len=dx*dx+dy*dy;
  const distance=Math.hypot(dx,dy);if(distance<8||distance>700)return null;
  let best=null,dist=3;
  for(const s of path.slice(0,-1)){
    const t=len?Math.max(0,Math.min(1,((s[1]-prior.x)*dx+(s[2]-prior.y)*dy)/len)):0;
    // Do not replay points at/behind the old target. Those cause visible snap-back.
    if(t<.22||t>.88)continue;
    const d=Math.hypot(prior.x+t*dx-s[1],prior.y+t*dy-s[2]);
    if(d>dist){best=s;dist=d;}
  }
  if(!best)return null;
  return [[0,best[1],best[2]],[Math.max(36,Math.min(58,end[0]-best[0])),end[1],end[2]]];
};
export class HoverPath {
  constructor(){this.samples=[];this.timers=new Map();this.targets=new Map();this.closed=false;}
  remember(event,t=performance.now()){this.samples.push({event,t});this.samples=this.samples.filter(s=>t-s.t<=155).slice(-5);}
  async key(){if(!this.roomKey){const k=location.hash.match(/^#room=[^,]+,([\w-]+)$/)?.[1];if(!k)throw Error('No room key');this.roomKey=crypto.subtle.importKey('jwk',{kty:'oct',alg:'A128GCM',k,ext:true},{name:'AES-GCM'},false,['decrypt','encrypt']);}return this.roomKey;}
  async read(e){return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(e.iv)},await this.key(),decode(e.c))));}
  async seal(m){const iv=crypto.getRandomValues(new Uint8Array(12));return {c:encode(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},await this.key(),new TextEncoder().encode(JSON.stringify(m))))),iv:encode(iv),to:null};}
  async packet(latest){const samples=this.samples;this.samples=[];
    if(samples.length<2 || samples.at(-1).event!==latest || samples.some(s=>s.event.c.length>1600))return latest;
    try{const ms=await Promise.all(samples.map(s=>this.read(s.event)));const last=ms.at(-1);
      if(!ms.every(m=>m.type==='MOUSE_LOCATION' && valid(m.payload) && m.payload.socketId===last.payload.socketId))return latest;
      return await this.seal({...last,payload:{...last.payload,holmHover:ms.map((m,i)=>[Math.round(samples[i].t-samples[0].t),m.payload.pointer.x,m.payload.pointer.y])}});
    }catch{return latest;}
  }
  cancel(id){const t=this.timers.get(id);if(t)t.forEach(clearTimeout);this.timers.delete(id);}
  async show(e,emit){if(this.closed)return;let m;
    if(e.c.length<=5000){try{m=await this.read(e);}catch{}}
    if(this.closed)return;
    if(m?.type!=='MOUSE_LOCATION')return emit(e);
    const p=m.payload,id=p?.socketId;if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))return emit(e);
    this.cancel(id);const prior=this.targets.get(id);
    if(!prior&&this.targets.size>=8){const oldest=this.targets.keys().next().value;this.cancel(oldest);this.targets.delete(oldest);}
    if(valid(p))this.targets.set(id,p.pointer);else this.targets.delete(id);
    if(!valid(p))return emit(e);
    const rawPath=trailPath(p)||p.holmHover;
    if(!validHoverPath(rawPath,p))return emit(e);
    const path=bendPath(rawPath,prior);
    if(!path)return emit(e);
    const {holmHover,...rest}=p;delete rest.pointer.trail;
    const mid=await this.seal({...m,payload:{...rest,pointer:{...rest.pointer,x:path[0][1],y:path[0][2]}}});
    if(this.closed)return;await emit(mid);if(this.closed)return;
    const timers=[];this.timers.set(id,timers);
    timers.push(setTimeout(()=>{if(this.closed||this.timers.get(id)!==timers)return;this.timers.delete(id);Promise.resolve(emit(e)).catch(()=>{});},path[1][0]));
  }
  close(){this.closed=true;for(const id of this.timers.keys())this.cancel(id);this.samples=[];this.targets.clear();this.roomKey=null;}
}
