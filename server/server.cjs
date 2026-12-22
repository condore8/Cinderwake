'use strict';
const {createServer} = require('node:http');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {randomUUID} = require('node:crypto');
const {WebSocketServer, WebSocket} = require('ws');
const {Rooms} = require('./rooms.cjs');

const page = readFileSync(join(__dirname,'status.html'));
const script = readFileSync(join(__dirname,'status.js'));
const head = {
  'cache-control':'no-store', 'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer',
  'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
};

function verifier(env) {
  const base = env.SUPABASE_URL, key = env.SUPABASE_PUBLISHABLE_KEY;
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(base || '') || !key?.startsWith('sb_publishable_'))
    throw Error('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY');
  return async token => {
    // Auth verifies the bearer. No signing key, administrative role, or client-supplied UID.
    const res = await fetch(base+'/auth/v1/user', {
      headers:{apikey:key,authorization:'Bearer '+token}, signal:AbortSignal.timeout(8500), redirect:'error'
    });
    if (!res.ok) { await res.body?.cancel(); return null; }
    const user = await res.json();
    if (typeof user.id !== 'string' || !user.id) return null;
    // Only read expiration after the exact token has been verified by Supabase.
    const claims = JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
    if (claims.sub !== user.id || !Number.isSafeInteger(claims.exp) || claims.exp*1000 <= Date.now()) return null;
    return {id:user.id, until:claims.exp*1000};
  };
}

function createApp({verify, origin='https://condore8.github.io', hostname=process.env.RENDER_EXTERNAL_HOSTNAME}) {
  const game = new Rooms(), probe = new Rooms(true);
  const pool = new WebSocketServer({noServer:true, perMessageDeflate:false, maxPayload:16384});
  let draining=false, pending=0, authBudget=24, lastRefill=performance.now();
  const release = (process.env.RENDER_GIT_COMMIT || 'local').slice(0,12);
  const server = createServer((req,res)=>{
    const reply = (code,type,body)=>{
      res.writeHead(code, {...head, 'content-type':type+'; charset=utf-8'});
      res.end(req.method==='HEAD'?undefined:body);
    };
    if (!['GET','HEAD'].includes(req.method)) return reply(405,'text/plain','Method not allowed');
    const path=req.url.split('?')[0];
    if (path==='/health') return reply(draining?503:200,'application/json',JSON.stringify({
      status:draining?'draining':'ok', service:'cinderwake', protocol:1, release
    }));
    if (path==='/') return reply(200,'text/html',page);
    if (path==='/status.js') return reply(200,'text/javascript',script);
    if (path==='/favicon.ico') return reply(204,'image/x-icon','');
    return reply(404,'text/plain','Not found');
  });
  server.headersTimeout=10000;
  server.requestTimeout=15000;
  server.maxHeadersCount=48;
  server.maxConnections=160;
  server.on('upgrade',(req,socket,buffer)=>{
    const abort=()=>socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const diag=req.url==='/probe';
    if (draining || pool.clients.size>=96 || (!diag && req.url!=='/game')) return abort();
    const local=hostname?'https://'+hostname:'http://'+req.headers.host;
    if (req.headers.origin!==local && (diag || req.headers.origin!==origin)) return abort();
    if (diag && [...pool.clients].filter(s=>s.test).length>=24) return abort();
    pool.handleUpgrade(req,socket,buffer,ws=>attach(ws,diag));
  });

  function attach(ws,diag) {
    const rooms=diag?probe:game;
    const opened=performance.now();
    let p=null, waiting=false, alive=true, bucket=40, last=opened, until=Infinity;
    ws.test=diag;
    const send=packet=>{
      if (ws.readyState!==WebSocket.OPEN) return;
      if (ws.bufferedAmount>65536) return ws.close(1013,'Slow connection');
      ws.send(JSON.stringify(packet));
    };
    function enter(id) {
      p=rooms.enter(id,send,performance.now());
      if(!p) ws.close(4009,'Session already open or room full');
    }
    ws.on('error',()=>ws.terminate());
    ws.on('close',()=>{clearTimeout(login);rooms.disconnect(p,performance.now())});
    ws.on('pong',()=>{alive=true});
    const login=setTimeout(()=>{if(!p)ws.close(4001,'Sign-in required')},12000);
    ws.check=()=>{
      if (!alive || ws.readyState!==WebSocket.OPEN) return ws.terminate();
      if (diag && performance.now()-opened>45000) return ws.close(1000,'Test ended');
      if (Date.now()>=until) return ws.close(4001,'Refresh session');
      alive=false;ws.ping();
    };
    ws.on('message',async(raw,binary)=>{
      if(ws.readyState!==WebSocket.OPEN) return;
      const now=performance.now();
      bucket=Math.min(40,bucket+(now-last)*0.015);last=now;
      if(--bucket<0 || binary || (p && raw.length>1024 && (diag || raw.length>15500))) return ws.close(1008,'Message limit');
      let msg;
      try { msg=JSON.parse(raw.toString()) } catch { return ws.close(1007,'Invalid JSON') }
      if (typeof msg?.type!=='string') return ws.close(1008,'Invalid message');
      if (p) {
        if (raw.length>1024 && msg.type!=='field')return ws.close(1008,'Message limit');
        if (Date.now()>=until) return ws.close(4001,'Refresh session');
        return rooms.command(p,msg,now);
      }
      if (waiting || msg.type!=='auth' || typeof msg.token!=='string' || !msg.token || msg.token.length>7200) return ws.close(4001,'Sign-in required');
      authBudget=Math.min(24,authBudget+(now-lastRefill)/500);lastRefill=now;
      if(pending>=10 || authBudget<1) return ws.close(1013,'Try again shortly');
      authBudget--;pending++;waiting=true;
      try{
        const valid=await verify(msg.token);
        if(ws.readyState!==WebSocket.OPEN) return;
        if (!valid) return ws.close(4001,'Invalid session');
        until=valid.until;
        enter(valid.id);
      } catch {ws.close(1013,'Sign-in unavailable')}
      finally {pending--}
    });
    if(diag)enter(randomUUID());
  }
  const timer=setInterval(()=>{
    for(const ws of pool.clients)ws.check();
    const now=performance.now();game.prune(now);probe.prune(now);
  },20000);
  timer.unref();
  function shutdown(){
    if(draining)return;
    draining=true;clearInterval(timer);
    server.close();
    for (const ws of pool.clients)ws.close(1012,'Server restarting');
    const deadline=setTimeout(()=>{for(const ws of pool.clients)ws.terminate();server.closeAllConnections()},4000);
    deadline.unref();
  }
  return {server,shutdown};
}

if(require.main===module){
  const app=createApp({verify:verifier(process.env)});
  const port=Number(process.env.PORT||10000);
  app.server.listen(port,'0.0.0.0',()=>console.log('Cinderwake ready on port '+port));
  for (const signal of ['SIGTERM','SIGINT'])process.once(signal,app.shutdown);
}
module.exports={createApp,verifier};
