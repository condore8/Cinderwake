'use strict';
const {randomUUID}=require('node:crypto');
const validPos=n=>Number.isFinite(n)&&Math.abs(n)<=250000;
const legal=/^[a-z0-9][a-z0-9 _-]{0,19}$/i;
const fail=(p,reason)=>p.send?.({type:'error',reason});
const member=(p)=>({handle:p.handle,tag:p.tag,name:p.name,online:!!p.send});
const live=(p,z,now)=>p?.send&&p.zone===z&&now-p.touch<1900;
const dist=(p,x,y)=>(p.x-x)**2+(p.y-y)**2;
function invitation(rooms,p,msg,now){
 const g=p.group;
 if(msg.type==='profile'){
  if(typeof msg.tag!=='string'||!/^[0-9a-f]{16}$/.test(msg.tag)||typeof msg.name!=='string'||!legal.test(msg.name))return fail(p,'bad_profile');
  for(const peer of rooms.players.values())if(peer!==p&&peer.send&&peer.tag===msg.tag)return fail(p,'already_connected');
  p.tag=msg.tag;p.name=msg.name;p.zone='';p.invite=null;p.sequence=0;
  p.send({type:'profile',version:24});
  return g?rooms.publish(g):rooms.notify(p);
 }
 if(!p.tag)return fail(p,'bad_profile');
 if(msg.type==='invite'){
  if(now<(p.inviteAt||0))return fail(p,'slow_down');
  p.inviteAt=now+1500;
  if(g&&(g.members.values().next().value!==p||g.run||g.members.size>=4))return fail(p,'leader_only');
  const q=[...rooms.players.values()].find(v=>v!==p&&v.send&&v.tag===msg.to);
  if(!q||q.group||q.solo||p.solo||q.invite?.until>now||q.blocks?.has(p.handle))return fail(p,'unavailable');
  const id=randomUUID();
  q.invite={id,from:p.handle,group:g?.code,until:now+30000};
  q.send({type:'invite',id,from:member(p)});
  return p.send({type:'sent',to:q.name});
 }
 if(msg.type==='answer'){
  const invite=p.invite;
  if(!invite||invite.id!==msg.id||now>=invite.until)return fail(p,'expired');
  p.invite=null;
  const q=[...rooms.players.values()].find(v=>v.handle===invite.from&&v.send);
  if(!q)return fail(p,'expired');
  if(msg.accept!==true){q.send({type:'declined',name:p.name});return}
  const party=q.group;
  if(g||p.solo||q.solo||(invite.group&&invite.group!==party?.code)||(party&&(party.run||party.members.size>=4||party.members.values().next().value!==q)))return fail(p,'unavailable');
  if(!party)rooms.command(q,{type:'party.create'},now);
  const next=q.group;
  if(!next)return fail(p,'unavailable');
  next.inviteOnly=true;next.members.add(p);p.group=next;p.zone='';
  return rooms.publish(next);
 }
 if(msg.type==='party.remove'){
  if(!g||g.members.values().next().value!==p)return fail(p,'leader_only');
  const q=[...g.members].find(v=>v!==p&&v.handle===msg.handle);
  if(!q)return fail(p,'unavailable');
  rooms.leave(q);if(q.send)rooms.notify(q);return;
 }
}
function field(p,m,now){
 const g=p.group,z=m.zone;
 if(!g||m.party!==g.code||typeof z!=='string'||!Number.isSafeInteger(m.seq)||m.seq<=p.sequence)return;
 if(!validPos(m.x)||!validPos(m.y)||!Array.isArray(m.rows)||m.rows.length>96)return;
 const r=g.run,isRift=!!r&&z===r.id;
 if(z&&!isRift&&!/^w[0-9]{1,2}$/.test(z))return;
 p.sequence=m.seq;p.x=m.x;p.y=m.y;p.touch=now;
 const entered=z!==p.zone;p.zone=z;
 if(!z)return;
 const area=isRift?r:g;
 const mobs=area.mobs??=new Map();
 if(isRift&&entered){
  p.send({type:'history',zone:z,dead:[...mobs].filter(([,e])=>!e.hp).map(([k])=>k),essence:r.essence||0,boss:r.boss,won:!!r.won});
 }
 if(isRift&&r.won)return;
 if(!isRift&&now>=(g.gc||0)){
  g.gc=now+5000;
  for(const [id,e] of mobs)if(now>e.at+220000||(!e.hp&&now>=e.until))mobs.delete(id);
 }
 const out=[],mine=[],seen=new Set();
 for(const row of m.rows){
  if(!Array.isArray(row)||row.length!==13)continue;
  const [id,max,hp,x,y,flags,warn,angle,rad,damage,ox,oy,respawn]=row;
  if(typeof id!=='string'||id.length>60||seen.has(id)||!(isRift?/^r(\d{1,5}|b)$/:/^w[\w.,-]+$/).test(id))continue;
  if(!row.slice(1).every(Number.isSafeInteger)||!validPos(x)||!validPos(y)||!validPos(ox)||!validPos(oy)||max<1||max>1e9||hp<1||hp>max||damage<0||damage>max||flags<0||flags>31||Math.abs(angle)>640||warn<0||warn>6000||rad<0||rad>1200||dist(p,x,y)>3500**2)continue;
  if(isRift&&id==='rb'&&!r.boss)continue;
  seen.add(id);
  const key=isRift?id:z+':'+id;
  let e=mobs.get(key);
  if(!e||!isRift&&!e.hp&&now>=e.until){
   if(mobs.size>=4096)continue;
   e={max,hp:isRift?max:hp,ox,oy,x,y,flags,warn,angle,rad,owner:p.handle,at:now,until:0};
   mobs.set(key,e);
  }
  if(e.max!==max||Math.abs(ox-e.ox)>4||Math.abs(oy-e.oy)>4)continue;
  let changed=false,death=false;
  if(e.hp){
   const owner=[...g.members].find(q=>q.handle===e.owner);
   if(e.owner!==p.handle&&(!live(owner,z,now)||now-e.at>2100||dist(owner,e.x,e.y)>Math.max(320**2,dist(p,e.x,e.y)*2.25))){
    e.owner=p.handle;changed=true;
   }
   if(e.owner===p.handle){
    if((e.flags&2)&&!(flags&2)&&Math.hypot(x-ox,y-oy)<15)e.hp=e.max;
    e.x=x;e.y=y;e.flags=flags;e.warn=warn;e.angle=angle;e.rad=rad;e.at=now;
    changed=true;
   }
   if(damage>0&&dist(p,e.x,e.y)<1600**2&&!(e.flags&2)){
    e.hp=Math.max(0,e.hp-damage);e.flags|=1;changed=true;
    if(!e.hp){
     death=true;e.until=isRift?Infinity:now+Math.min(180,Math.max(4,respawn))*1000;
     if(isRift){
      if(id==='rb')r.won=true;
      else{
       r.essence=(r.essence||0)+1;
       if(!r.boss&&r.essence>=310+Math.min(220,12*(r.tier-1)))r.boss=[e.x,e.y];
      }
     }
    }
   }
  }
  const update=[id,e.hp,e.x,e.y,e.owner,e.flags,e.warn,e.angle,e.rad,death,(!e.hp&&!isRift)?Math.ceil((e.until-now)/1000):0];
  if(changed)out.push(update);else mine.push(update);
  if(isRift&&r.won)break;
 }
 for(const q of g.members){
  if(!q.send||q.zone!==z)continue;
  const visible=q===p?out.concat(mine):out.filter(a=>a[9]||dist(q,a[2],a[3])<1500**2);
  if(visible.length)q.send({type:'field',party:g.code,zone:z,rows:visible,essence:isRift?r.essence||0:0,boss:isRift?r.boss:undefined,won:isRift&&!!r.won});
 }
}
module.exports={member,invitation,field};
