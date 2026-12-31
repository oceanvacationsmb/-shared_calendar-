const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {PGlite} = require('@electric-sql/pglite');
const express = require('express');
const {Webhook} = require('svix');
const {mount,processJob} = require('./index');
const {EVENT,extract,resolve,hash} = require('./guest');
const {subscribe,endpoint,send} = require('./client');
const createdAt = new Date().toISOString();
const event = {event:EVENT, conversation:{_id:'cid',conversationWith:'Guest'},
  message:{type:'fromGuest',createdAt,body:'Door 1234, phone 555-555-1234'}};
const api = async path => {
  if (path.endsWith('/posts')) return {posts:[{_id:'mid',createdAt,from:{type:'guest'}}]};
  if (path.endsWith('/cid')) return {type:'guest',meta:{reservations:[{listing:{_id:'lid'}}]}};
  assert.match(path,/^\/listings\/lid\?/);
  return {active:true,nickname:'Ocean'};
};
test('Guesty sample shape without reservation or post ID resolves as inquiry',async()=>{
  const {mail} = await resolve(extract(event),api,Date.now(),'owner@example.com');
  assert.equal(mail.subject,'OCEAN GUESTY NEW MESSAGE');
  assert.deepEqual(mail.to,['oceanvacationsmb@gmail.com']);
  assert.match(mail.text,/Ocean/);
  assert.doesNotMatch(mail.text,/1234|555-|Reservation/);
  assert.equal(await resolve(extract(event),p=>p.startsWith('/listings')?{active:false}:api(p),Date.now()),undefined);
  await assert.rejects(resolve(extract(event),p=>p.endsWith('/posts')?{posts:[]}:api(p),Date.now()),/post-unresolved/);
});
test('ignore staff, owners, automated, imported and stale events',()=>{
  for (const fields of [{isAutomatic:true},{isFromMigration:true},{type:'fromHost'},
    {createdAt:'2020-01-01'},{module:'log'}])
    assert.equal(extract({...event,message:{...event.message,...fields}}),undefined);
  assert.equal(extract({...event,event:'reservation.messageSent'}),undefined);
  assert.equal(extract({...event,conversation:{_id:'cid',conversationWith:'Owner'}}),undefined);
});
test('register only once for the fixed URL',async()=>{
  const hooks=[];
  const request=async(path,body)=>{
    if (path.startsWith('/webhooks-v2/secret?')) return {secret:'whsec_test'};
    assert.equal(path,'/webhooks');
    if (body) hooks.push(body);
    return hooks;
  };
  await subscribe(request); await subscribe(request);
  assert.deepEqual(hooks,[{url:endpoint,events:[EVENT]}]);
});

test('signed HTTP delivery, durable SQL queue, duplicate IDs and ambiguous mail retry',async t=>{
  const sql = new PGlite();
  t.after(()=>sql.close());
  await sql.exec('create role anon; create role authenticated; create role service_role;');
  await sql.exec(readFileSync(__dirname+'/queue.sql','utf8'));
  const query=async(q,args=[])=>(await sql.query(q,args)).rows;
  const claim=async()=> (await query('select * from guesty_inbox_claim()'))[0];
  const db=async(path,opts)=>{
    const data=JSON.parse(opts.body||'{}');
    if (path.endsWith('_accept')) return query('select guesty_inbox_accept($1,$2,$3)',[data.d,data.e,data.info]);
    if (path.endsWith('_claim')) return [];
    if (opts.method!=='PATCH') return [];
    const params = new URLSearchParams(path.split('?')[1]);
    const sets=Object.keys(data).map((k,i)=>k+'=$'+(i+3)).join(',');
    try {
      return await query('update guesty_inbox_jobs set '+sets+' where delivery=$1 and attempts=$2 returning *',
        [params.get('delivery').slice(3),params.get('attempts').slice(3),...Object.values(data)]);
    } catch(e) {throw Error(e.code);}
  };
  const app=express();
  const secret='whsec_'+Buffer.alloc(32,4).toString('base64');
  const env={GUESTY_INBOX_ENABLED:'true',GUESTY_INBOX_SIGNING_SECRET:secret,
    GUESTY_CLIENT_ID:'fixture',GUESTY_CLIENT_SECRET:'fixture',RESEND_API_KEY:'fixture',
    GUESTY_INBOX_FROM:'owner@example.com',SETTINGS_ADMIN_KEY:'fixture'};
  const worker=mount(app,{express,requireSettingsAdmin:(_,res)=>res.sendStatus(401),env,supabaseRequest:db});
  await worker.ready;
  worker.stop();
  const server=app.listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  assert.equal((await fetch(url+'/api/guesty-inbox/status')).status,401);
  async function post(d,e,tamper=false) {
    const date=new Date();
    const body=JSON.stringify({...event,reservationId:'rid',listingId:'lid',meta:{eventId:e}});
    const signature=new Webhook(secret).sign(d,date,body);
    return (await fetch(url+new URL(endpoint).pathname,{method:'POST',body:body+(tamper?' ':''),
      headers:{'content-type':'application/json','svix-id':d,'svix-timestamp':String(Math.floor(+date/1000)),
        'svix-signature':signature}})).status;
  }
  assert.equal(await post('a','a',true),401);
  for (const [d,e] of [['a','a'],['a','a'],['b','a'],['c','c']]) assert.equal(await post(d,e),204);
  const jobs=new Map();
  const deliver=(mail,key)=>send(mail,key,env,async(_,options)=>{
    const k=options.headers['Idempotency-Key'];
    assert.match(mail.text,/Reservation: rid/);
    if (!jobs.has(k)) {jobs.set(k,options.body);throw Error('timeout');}
    assert.equal(jobs.get(k),options.body);
    return Response.json({id:'accepted'});
  });
  const processOne=async()=>processJob(await claim(),{api,db,deliver,sender:env.GUESTY_INBOX_FROM});
  await processOne();
  await processOne();
  assert.equal(await claim(),undefined);
  await query("update guesty_inbox_jobs set due=now() where state='retry'");
  await processOne();
  assert.equal(jobs.size,1);
  const rows=await query('select * from guesty_inbox_jobs');
  assert.equal(rows.find(r=>r.delivery===hash('a')).duplicates,2);
  assert.deepEqual(rows.map(r=>r.state).sort(),['duplicate','sent']);
  assert.doesNotMatch(JSON.stringify(rows),/Door|555-555/);
});

test('confirmed stay resolves a missing listing and includes only a safe link',async()=>{
  const details=extract({...event,reservationId:'rid',conversation:{...event.conversation,
    url:'https://app.guesty.com/inbox/cid?private=secret'}});
  const {mail}=await resolve(details,async path=>{
    if (path.endsWith('/cid')) return {type:'guest'};
    if (path.startsWith('/reservations-v3')) return [{_id:'rid',stay:[{unitId:'lid'}]}];
    return api(path);
  },Date.now());
  assert.ok(mail.text.endsWith('https://app.guesty.com/inbox/cid'));
  assert.equal(extract({...event,conversationUrl:'https://invalid.example/inbox/cid'}).link,undefined);
});
