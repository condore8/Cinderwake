'use strict';
const el=id=>document.getElementById(id);
function show(id,label,state='') {
  const field=el(id);
  field.textContent=label;
  field.dataset.state=state;
}
async function check(){
  try{
    const r=await fetch('/health',{signal:AbortSignal.timeout(15000)});
    const data=await r.json();
    if(!r.ok||data.status!=='ok') throw Error();
    show('health','Server online','good');
    show('version','Game server  ·  '+data.release);
  }catch{show('health','Check failed','bad')}
  el('run').disabled=false;
}
function play(){
  el('run').disabled=true;
  const players=[], states=[null,null], ready=new Set();
  const report=(i,v)=>players[i].send(JSON.stringify(v));
  let next=0, stage=0, done=false, code, room;
  const timer=setTimeout(()=>finish(false),20000);
  show('result','Connecting to the server…','now');
  show('sockets','0 / 2');show('rift','Waiting');show('hp','100 HP');show('kills','0');
  function finish(ok){
    if(done)return;
    done=true;clearTimeout(timer);
    for(const s of players) s.close();
    show('result',ok?'Passed. Both players saw one defeat.':'Could not finish. Wait a moment and try again.',ok?'good':'bad');
    el('run').textContent='Run again';el('run').disabled=false;
  }
  function onMessage(i,packet){
    if(done)return;
    if(packet.type==='error')return finish(false);
    if(packet.type==='ready'){
      ready.add(i);show('sockets',ready.size+' / 2',ready.size===2?'good':'now');
      if(ready.size===2){show('result','Creating a private test party…','now');report(0,{type:'party.create'})}
      return;
    }
    if(packet.type!=='state'||!packet.code)return;
    if(i===0&&!code){
      code=packet.code;report(1,{type:'party.join',code});return;
    }
    if(packet.code!==code)return finish(false);
    if(i===0&&packet.members.length===2&&stage===0){
      stage=1;report(0,{type:'rift.open',tier:1});
    }
    const r=packet.rift;
    if(!r)return;
    if(room&&r.id!==room)return finish(false);
    room=r.id;states[i]=r;
    if(!states.every(s=>s&&s.revision===next))return;
    if(!states.every(s=>s.seed===r.seed&&s.targetHp===100-50*next&&s.kills===Number(next===2)))return finish(false);
    show('rift','Shared','good');show('hp',r.targetHp+' HP',next===2?'good':'now');
    show('kills',String(r.kills),next===2?'good':'');
    if(next===2)return finish(true);
    const attacker=next++;
    show('result','Player '+(attacker+1)+' strikes the target…','now');
    setTimeout(()=>{if(!done)report(attacker,{type:'training.swing',room,seq:1})},460);
  }
  for(let i=0;i<2;i++){
    const s=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/probe');
    players.push(s);
    s.onmessage=e=>onMessage(i,JSON.parse(e.data));
    s.onclose=s.onerror=()=>finish(false);
  }
}
el('run').onclick=play;
check();
