'use strict';
const {randomBytes, randomUUID} = require('node:crypto');

const {member,invitation,field}=require('./party.cjs');
const REJOIN_MS = 120_000;
const TARGET_HP = 100;
const HIT = 50;
const SWING_MS = 450;

// One local process owns the simulation. Only the session layer supplies player IDs.
// The diagnostic instance has no connection to players, saves or world research.
class Rooms {
  constructor(diagnostic = false) {
    this.diagnostic = diagnostic;
    this.groups = new Map();
    this.players = new Map();
  }

  enter(id, send, now) {
    this.prune(now);
    let p = this.players.get(id);
    if (!p) {
      if (this.players.size >= 128) return null;
      p = {id, handle: randomUUID(), group: null, solo: null};
      this.players.set(id, p);
    }
    if (p.send) return null;
    p.send = send;
    p.until = Infinity;
    send({type: 'ready', protocol: 1, self: p.handle, mode: this.diagnostic ? 'test' : 'playtest'});
    this.notify(p);
    return p;
  }

  disconnect(p, now) {
    if (!p?.send) return;
    p.send = null;
    p.until = this.diagnostic ? now : now + REJOIN_MS;
    if (this.diagnostic) this.remove(p);
    else if (p.group) this.publish(p.group);
  }

  prune(now) {
    for (const p of this.players.values()) if (now >= p.until) this.remove(p);
  }

  remove(p) {
    this.leave(p);
    this.players.delete(p.id);
  }

  leave(p) {
    const g = p.group;
    if (!g) return;
    g.members.delete(p);
    p.group = null;
    p.zone='';
    if(g.inviteOnly&&g.members.size===1){
      const last=g.members.values().next().value;
      g.members.clear();last.group=null;last.zone='';
      if(last.send)this.notify(last);
    }
    if (!g.members.size) this.groups.delete(g.code);
    else this.publish(g);
  }

  publish(g) {
    for (const peer of g.members) if (peer.send) this.notify(peer);
  }

  notify(p) {
    const g = p.group;
    const members = g ? [...g.members] : [p];
    const run = g ? g.run : p.solo;
    // A client sees only its own party's ephemeral handles, never Supabase UUIDs.
    p.send?.({
      type: 'state', code: g?.code || null,
      members: members.map(member),
      rift:run ? {id:run.id, scope:g?'party':'solo', seed:run.seed, gen:1, tier:run.tier, cleared:!!run.won,
        targetHp:run.hp, maxHp:TARGET_HP, revision:run.rev, kills:run.kills, lastHit:run.last} : null
    });
  }

  command(p, msg, now) {
    if (!p?.send || this.players.get(p.id) !== p) return;
    const fail = reason => p.send({type:'error', reason});
    const g = p.group;
    if(!this.diagnostic){
      // No history or cross-room fallback. Only the authenticated socket supplies identity.
      if(msg.type==='party.chat'||msg.type==='party.fx'){
        if(!p.tag||!g||g.code!==msg.party||!g.members.has(p))return;
        if(msg.type==='party.chat'){
          if(typeof msg.body!=='string'||msg.body.length>180||now<(p.chatAt||0))return;
          const body=msg.body.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
          if(!body)return;
          p.chatAt=now+950;
          const packet={type:msg.type,party:g.code,tag:p.tag,handle:p.handle,name:p.name,body};
          for(const q of g.members)if(q.group===g)q.send?.(packet);
        }else{
          const f=msg.fx;
          if(!g.run||msg.rift!==g.run.id||now<(p.fxAt||0)||!Array.isArray(f)||f.length!==5||
             !f.every(n=>Number.isFinite(n)&&Math.abs(n)<250000)||!Number.isInteger(f[0])||f[0]<0||f[0]>31)return;
          p.fxAt=now+90;
          for(const q of g.members)if(q!==p&&q.group===g)q.send?.({type:msg.type,party:g.code,rift:g.run.id,tag:p.tag,fx:f});
        }
        return;
      }
      if(msg.type==='vitals'){
        if(!g||msg.party!==g.code||now<(p.vitalsAt||0)||!Array.isArray(msg.v)||msg.v.length!==3||!msg.v.every(n=>Number.isSafeInteger(n)&&n>=0&&n<1e8))return;
        p.vitalsAt=now+155;
        const pos=msg.pos;
        const inside=g.run&&msg.rift===g.run.id&&Array.isArray(pos)&&pos.length===8&&pos[0]===msg.rift&&pos.slice(1).every(Number.isFinite);
        for(const q of g.members)if(q!==p&&q.send)q.send({type:'vitals',tag:p.tag,v:msg.v,pos:inside?pos:null});
        return;
      }
      if(msg.type==='field'){
        const cleared=!!g?.run?.won;
        field(p,msg,now);
        if(!cleared&&g?.run?.won)this.publish(g);
        return;
      }
      if(['invite','answer','party.remove','profile'].includes(msg.type))return invitation(this,p,msg,now);
    }
    if (msg.type === 'sync') return this.notify(p);
    if (msg.type === 'party.create') {
      if (g || p.solo) return fail('leave_first');
      let code;
      do { code = randomBytes(8).toString('hex'); } while (this.groups.has(code));
      p.group = {code, members:new Set([p]), run:null};
      this.groups.set(code, p.group);
      return this.notify(p);
    }
    if (msg.type === 'party.join') {
      if (g || p.solo) return fail('leave_first');
      const group = typeof msg.code === 'string' && this.groups.get(msg.code);
      if (!group || group.inviteOnly || group.members.size >= (this.diagnostic ? 2 : 4)) return fail('unavailable');
      if (group.run) return fail('roster_locked');
      group.members.add(p);
      p.group = group;
      return this.publish(group);
    }
    if (msg.type === 'party.leave') {
      this.leave(p);
      return this.notify(p);
    }
    let run = g ? g.run : p.solo;
    if (msg.type === 'rift.open') {
      if (run) return this.notify(p); // concurrent opens resolve to the first accepted run
      if (this.diagnostic && g?.members.size !== 2) return fail('need_pair');
      if (!Number.isInteger(msg.tier) || msg.tier < 1 || msg.tier > 100) return fail('invalid_tier');
      run = {id:randomUUID(), seed:randomBytes(4).readUInt32LE(), tier:msg.tier,
        rev:0, hp:TARGET_HP, kills:0, last:null, attack:new Map()};
      if (g) g.run = run;
      else p.solo = run;
    } else if (msg.type === 'rift.close') {
      if (!run || run.id !== msg.room) return fail('wrong_room');
      if (g && g.members.values().next().value !== p) return fail('leader_only');
      if (g) g.run = null;
      else p.solo = null;
    } else if (msg.type === 'training.swing') {
      if (!run || run.id !== msg.room) return fail('wrong_room');
      if (run.hp <= 0) return fail('target_down');
      const previous = run.attack.get(p);
      if (!Number.isSafeInteger(msg.seq) || msg.seq <= (previous?.seq || 0)) return fail('out_of_order');
      if (previous && now < previous.next) return fail('cooldown');
      run.attack.set(p, {seq:msg.seq, next:now+SWING_MS});
      run.hp = Math.max(0,run.hp-HIT); // fixed server damage for the training encounter only
      run.last = p.handle;
      run.rev++;
      if (run.hp === 0) run.kills++;
    } else return fail('unsupported');
    if (g) this.publish(g);
    else this.notify(p);
  }
}
module.exports = {Rooms};
