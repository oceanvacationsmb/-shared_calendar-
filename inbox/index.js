const { Webhook } = require('svix');
const { extract, resolve, hash } = require('./guest');
const { guesty, subscribe, send, endpoint } = require('./client');
const table = 'guesty_inbox_jobs';
const safeError = error => /^(guesty-\d+|email-\d+|email-unconfirmed|rate-limited|post-unresolved|unknown-sender|unknown-conversation|missing-identity|missing-metadata|subscription-conflict|missing-signing-key)$/.test(error.message)
  ? error.message : 'service-failure';

async function processJob(job, {db, api, sender, deliver, linkTemplate}) {
  const filter = '?delivery=eq.' + job.delivery + '&attempts=eq.' + job.attempts;
  const patch = changes => db(table + filter, {method:'PATCH',
    headers:{Prefer:'return=representation'}, body:JSON.stringify(changes)});
  const finish = (state, extra) => patch({state, due:null, error:null, ...extra});
  try {
    if (!job.mail) {
      const message = await resolve(job.details, api, Date.parse(job.received), sender, linkTemplate);
      if (!message) return finish('ignored');
      try {
        // Unique message_key handles redeliveries with different transport IDs.
        [job] = await patch({...message, first_send:new Date().toISOString(), state:'sending'});
        if (!job) return;
      } catch (err) {
        if (err.message.includes('23505')) return finish('duplicate');
        throw err;
      }
    }
    // Never retry an ambiguous provider result outside its 24h idempotency window.
    if (Date.now() - Date.parse(job.first_send) >= 23*3600000)
      return finish('failed', {error:'delivery-review-required'});
    await deliver(job.mail, job.message_key);
    return finish('sent', {sent_at:new Date().toISOString(),mail:null});
  } catch (err) {
    const error = safeError(err);
    if (job.attempts >= 16) return finish('failed', {error});
    const delay = Math.min(3600, 5 * 2 ** (job.attempts - 1));
    await patch({state:'retry',error,due:new Date(Date.now() + delay*1000).toISOString()});
  }
}

function mount(app, {express, requireSettingsAdmin, supabaseRequest, env=process.env,
  api=guesty(env), deliver=(mail,key)=>send(mail,key,env)}) {
  if (env.GUESTY_INBOX_ENABLED !== 'true') return;
  const db = (path, options) => supabaseRequest(path, {signal:AbortSignal.timeout(3500), ...options});
  const rpc = (name, args={}) => db('rpc/guesty_inbox_' + name, {method:'POST',body:JSON.stringify(args)});
  let verifier, lastError, busy=false, setupAfter=0, idleUntil=0;
  const statusPath = table + '?select=last_received,state,attempts,duplicates,error,sent_at&order=last_received.desc&limit=30';
  app.get('/api/guesty-inbox/status', requireSettingsAdmin, async (_,res) => {
    res.set('Cache-Control','no-store');
    try {
      const recent = await db(statusPath);
      res.json({endpoint,ready:!!verifier,lastError,recent});
    } catch { res.status(503).json({ready:false,error:'storage-unavailable'}); }
  });

  // Mounted before express.json so Svix sees the exact signed bytes.
  app.post(new URL(endpoint).pathname, express.raw({type:'application/json',limit:'1mb',inflate:false}),
    async (req,res) => {
      if (!verifier) return res.sendStatus(503);
      let payload;
      try {
        if (!req.headers['svix-id'] || !req.headers['svix-signature'] || !req.headers['svix-timestamp']) return res.sendStatus(401);
        verifier.verify(req.body,{
          'svix-id':req.headers['svix-id'], 'svix-signature':req.headers['svix-signature'],
          'svix-timestamp':req.headers['svix-timestamp']
        });
        payload = JSON.parse(req.body.toString("utf8"));
      } catch { return res.sendStatus(401); }
      try {
        const info = extract(payload);
        if (info) {
          await rpc('accept',{d:hash(req.headers['svix-id']),
            e:payload.meta?.eventId ? hash(String(payload.meta.eventId)) : null, info});
          idleUntil = 0;
        }
        res.sendStatus(204);
        if (info) setImmediate(tick);
      } catch { lastError='ingest-failed'; res.sendStatus(503); }
    });

  async function tick() {
    if (busy || Date.now() < idleUntil) return;
    busy = true;
    try {
      if (!verifier) {
        if (Date.now() < setupAfter) return;
        setupAfter = Date.now()+300000;
        if (!env.GUESTY_CLIENT_ID || !env.GUESTY_CLIENT_SECRET || !env.RESEND_API_KEY ||
            !/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(env.GUESTY_INBOX_FROM) || !env.SETTINGS_ADMIN_KEY) {
          lastError='configuration-incomplete';
          return;
        }
        await db(statusPath);
        const secret = env.GUESTY_INBOX_SIGNING_SECRET || await subscribe(api);
        verifier = new Webhook(secret);
        lastError=null;
      }
      const [job] = await rpc('claim');
      if (!job) { idleUntil = Date.now()+15000; return; }
      await processJob(job,{db,api,sender:env.GUESTY_INBOX_FROM,linkTemplate:env.GUESTY_INBOX_LINK,deliver});
    } catch (err) {
      lastError=safeError(err);
      idleUntil=Date.now()+15000;
    } finally { busy=false; }
  }
  const timer = setInterval(tick,1000);
  timer.unref();
  return {ready:Promise.resolve().then(tick),stop:()=>clearInterval(timer)};
}
module.exports = {mount,processJob};
