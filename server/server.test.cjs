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
test('invites require consent, expire and limit combat to the party',()=>{
 const {games,act,connect,latest,step}=play();
 const a=connect('a'),b=connect('b'),c=connect('c'),d=connect('d');
 for(const [i,p] of [a,b,c,d].entries())act(p.id,p,'profile',{name:p.id,tag:String(i).repeat(16)});
 const invite=()=>{act('a',a,'invite',{to:b.tag});return latest('b').id};
 let id=invite();assert.equal(a.group,null);assert.equal(b.group,null);
 act('b',b,'answer',{id,accept:false});assert.equal(latest('a').type,'declined');
 step(1800);id=invite();step(32000);assert.equal(act('b',b,'answer',{id,accept:true}).reason,'expired');
 id=invite();act('b',b,'answer',{id,accept:true});assert.equal(a.group,b.group);assert.equal(latest('a').members.length,2);
 assert.equal(act('c',c,'party.join',{code:a.group.code}).reason,'unavailable');
 const mob=(p,seq,n,zone='w0',key='w01')=>act(p.id,p,'field',{party:a.group.code,zone,x:0,y:0,seq,rows:[[key,100,100,22,0,1,0,0,0,n,22,0,18]]});
 mob(b,1,0);mob(a,1,43);assert.equal(latest('b').rows[0][1],57);
 mob(a,1,43);mob(c,2,100);assert.equal(latest('b').rows[0][1],57);
 mob(b,2,57);for(const p of [a,b])assert.equal(latest(p.id).rows[0][9],true);
 mob(a,2,70);assert.equal(latest('a').rows[0][9],false);
 step(19000);mob(a,3,0);assert.equal(latest('a').rows[0][1],100);
 const room=act('b',b,'rift.open',{tier:1}).rift.id;mob(a,4,80,room,'r1');mob(b,3,60,room,'r1');
 assert.equal(latest('a').essence,1);mob(a,5,90,room,'r1');assert.equal(latest('a').essence,1);
 act('b',b,'party.leave');assert.equal(a.group,null);assert.equal(b.group,null);assert.equal(games.groups.size,0);
});
test('party vitals, transfers, separate groups and a single rift warden',()=>{
 const {connect,act,latest,step}=play(),ids=['a','b','c','d'];
 const [a,b,c,d]=ids.map((id,i)=>{let p=connect(id);act(id,p,'profile',{tag:String(i).repeat(16),name:id});return p});
 function join(a,b){
  act(a.id,a,'invite',{to:b.tag});
  act(b.id,b,'answer',{id:latest(b.id).id,accept:true});
 }
 join(a,b);join(c,d);
 const v=[80,150,90];
 act('a',a,'vitals',{party:a.group.code,v});assert.deepEqual(latest('b').v,v);assert.equal(latest('c').type,'state');
 let seq=0;
 function strike(p,z,n,id='w1'){
  return act(p.id,p,'field',{seq:++seq,party:p.group.code,x:0,y:0,zone:z,rows:[[id,100,100,1,1,1,0,0,0,n,1,1,25]]});
 }
 assert.equal(strike(a,'w0',70).rows[0][1],30);
 assert.equal(strike(c,'w0',10).rows[0][1],90);
 const id=act('a',a,'rift.open',{tier:1}).rift.id;
 strike(b,id,0,'r1');
 for(let j=0;j<310;j++){strike(a,id,100,'r'+j);step(160)}
 assert.equal(latest('b').essence,310);assert.deepEqual(latest('b').boss,[1,1]);
 assert.equal(strike(a,id,60,'rb').won,false);assert.equal(strike(b,id,40,'rb').rift.cleared,true);
 assert.equal(latest('a').rift.cleared,true);assert.equal(a.group.run.essence,310);
 assert.equal(latest('c').rows[0][1],90);
 assert.equal(act('a',a,'sync').rift.cleared,true);
});
test('party messages and rift FX are isolated, roster-bound and server-attributed',()=>{
 const {connect,act,latest,step}=play();
 const [a,b,c,d]=['a','b','c','d'].map((id,i)=>{const p=connect(id);act(id,p,'profile',{tag:String(i).repeat(16),name:id});return p});
 for(const [u,v] of [[a,b],[c,d]]){
  act(u.id,u,'invite',{to:v.tag});
  act(v.id,v,'answer',{id:latest(v.id).id,accept:true});
 }
 const party=a.group.code,other=latest('c'),body='private';
 act('a',a,'party.chat',{party,body,name:'c',tag:d.tag});
 assert.deepEqual(latest('b'),{type:'party.chat',party,body,tag:a.tag,name:a.name,handle:a.handle});
 assert.equal(latest('a'),latest('b'));assert.equal(latest('c'),other);
 const sent=latest('b');
 act('c',c,'party.chat',{party,body:'other group'});
 act('a',a,'party.chat',{party,body:'too fast'});
 step(1200);act('a',a,'party.chat',{party,body:'x'.repeat(181)});
 assert.equal(latest('b'),sent);
 const rift=act('b',b,'rift.open',{tier:1}).rift.id,fx=[2,55,44,0.2,600];
 act('a',a,'party.fx',{party,rift:'different',fx});assert.equal(latest('b').type,'state');
 act('a',a,'party.fx',{party,rift,fx});assert.deepEqual(latest('b').fx,fx);assert.equal(latest('c'),other);
 act('b',b,'party.leave');const before=latest('a');
 act('b',b,'party.chat',{party,body});assert.equal(latest('a'),before);
});
