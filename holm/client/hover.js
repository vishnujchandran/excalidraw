// Opt-in hover-path packet helper. Never sends a request for an individual sample.
// Samples use scene coordinates from Excalidraw, not potentially zoomed DOM pixels.
import {encode,decode} from './transport.js';
const valid=p=>p?.button==='up' && p.pointer?.tool==='pointer' && Number.isFinite(p.pointer.x) && Number.isFinite(p.pointer.y);
export class HoverPath {
  constructor(){this.samples=[];this.closed=false;}
  remember(event,t=performance.now()){this.samples.push({event,t});this.samples=this.samples.filter(s=>t-s.t<=155).slice(-5);}
  async key(){if(!this.roomKey){const k=location.hash.match(/^#room=[^,]+,([\w-]+)$/)?.[1];if(!k)throw Error('No room key');this.roomKey=crypto.subtle.importKey('jwk',{kty:'oct',alg:'A128GCM',k,ext:true},{name:'AES-GCM'},false,['decrypt','encrypt']);}return this.roomKey;}
  async read(e){return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(e.iv)},await this.key(),decode(e.c))));}
  async seal(m){const iv=crypto.getRandomValues(new Uint8Array(12));return {c:encode(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},await this.key(),new TextEncoder().encode(JSON.stringify(m))))),iv:encode(iv),to:null};}
  async packet(latest){const samples=this.samples;this.samples=[];
    if(samples.length<2 || samples.at(-1).event!==latest || samples.some(s=>s.event.c.length>1600))return latest;
    try{const ms=await Promise.all(samples.map(s=>this.read(s.event)));const last=ms.at(-1);
      if(!ms.every(m=>m.type==='MOUSE_LOCATION' && valid(m.payload) && m.payload.socketId===last.payload.socketId))return latest;
      // Keep the normal pointer.trail on the latest message. The canvas renderer
      // consumes that compact sample window and animates locally. holmHover is a
      // compatibility hint only; do not replay it here as timed fake packets.
      return await this.seal({...last,payload:{...last.payload,holmHover:ms.map((m,i)=>[Math.round(samples[i].t-samples[0].t),m.payload.pointer.x,m.payload.pointer.y])}});
    }catch{return latest;}
  }
  async show(e,emit){return emit(e);}
  close(){this.closed=true;this.samples=[];this.roomKey=null;}
}
