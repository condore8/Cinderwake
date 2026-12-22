'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {WebSocket}=require('ws');
const {Rooms}=require('./rooms.cjs');
const {createApp}=require('./server.cjs');

function play(){
 const games=new Rooms(),messages={};
 let t=0;
 function connect(id){return games.enter(id,x=>messages[id]=x,t)}
 const latest=id=>messages[id];
 function act(id,p,type,params={}){
  games.command(p,{type,...params},t);
  return latest(id);
 }
 return {games,connect,act,latest,step:n=>t+=n};
}
test('two simultaneous opens, separate solo instance, locked roster and no forged damage',()=>{
 const {connect,act,latest}=play(),a=connect('a'),b=connect('b'),c=connect('c');
 const {code}=act('a',a,'party.create');
 act('b',b,'party.join',{code});
 const run=act('a',a,'rift.open',{tier:4}).rift;
 assert.deepEqual(act('b',b,'rift.open',{tier:7}).rift,run);
 assert.equal(act('c',c,'party.join',{code}).reason,'roster_locked');
 const solo=act('c',c,'rift.open',{tier:2}).rift;
 assert.notEqual(solo.id,run.id);assert.equal(solo.scope,'solo');
 assert.equal(act('c',c,'training.swing',{room:run.id,seq:1}).reason,'wrong_room');
 const room=run.id;
 act('a',a,'training.swing',{room,seq:1,damage:50000});
 assert.equal(latest('b').rift.targetHp,50);
 assert.equal(act('a',a,'training.swing',{room,seq:1}).reason,'out_of_order');
 assert.equal(act('a',a,'training.swing',{room,seq:2}).reason,'cooldown');
 act('b',b,'training.swing',{room,seq:1});
 assert.equal(latest('a').rift.kills,1);assert.equal(latest('b').rift.targetHp,0);
 assert.equal(act('b',b,'training.swing',{room,seq:2}).reason,'target_down');
 assert.equal(act('b',b,'rift.close',{room}).reason,'leader_only');
 act('a',a,'party.leave');assert.equal(latest('a').rift,null);assert.equal(latest('b').rift.kills,1);
});
test('four seats, reconnect window, session exclusivity, cleanup',()=>{
 const {games,connect,act,latest,step}=play(),a=connect('a');
 const {code}=act('a',a,'party.create');
 for(const id of ['b','c','d'])act(id,connect(id),'party.join',{code});
 assert.equal(latest('a').members.length,4);
 assert.equal(act('e',connect('e'),'party.join',{code}).reason,'unavailable');
 assert.equal(connect('a'),null);
 const r=act('a',a,'rift.open',{tier:1}).rift;
 games.disconnect(a,0);step(10000);const back=connect('a');
 assert.deepEqual(latest('a').rift,r);
 games.disconnect(back,10000);step(130000);connect('a');assert.equal(latest('a').rift,null);
 assert.equal(latest('b').rift.id,r.id);
});
test('HTTP readiness and authenticated WebSocket with invalid-token rejection',{timeout:10000},async t=>{
 const app=createApp({hostname:'',verify:async token=>token==='valid'?{id:'local',until:Date.now()+10000}:null});
 const {server}=app;t.after(app.shutdown);
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const host='127.0.0.1:'+server.address().port;
 assert.equal((await (await fetch('http://'+host+'/health')).json()).status,'ok');
 assert.equal((await fetch('http://'+host+'/server.cjs')).status,404);
 const client=()=>new WebSocket('ws://'+host+'/game',{origin:'https://condore8.github.io'});
 const invalid=client();await once(invalid,'open');
 invalid.send(JSON.stringify({type:'auth',token:'invalid'}));assert.equal((await once(invalid,'close'))[0],4001);
 const good=client();await once(good,'open');
 good.send(JSON.stringify({type:'auth',token:'valid'}));
 assert.equal(JSON.parse((await once(good,'message'))[0]).type,'ready');good.close();
});
