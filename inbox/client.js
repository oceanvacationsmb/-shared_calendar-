const { EVENT } = require('./guest');
const endpoint = 'https://shared-calendar-api.onrender.com/api/webhooks/guesty/inbox';
const base = 'https://open-api.guesty.com';
const sleep = ms => new Promise(done => setTimeout(done, ms));

// Same Open API OAuth credentials and request pacing as guesty_gaps.
// Only the serial worker and the one-time setup use this client.
function guesty(env, request = fetch) {
  let token, expires = 0, next = 0;
  async function api(path, options) {
    if (next > Date.now() + 1000) throw Error('rate-limited');
    await sleep(Math.max(0, next - Date.now()));
    next = Date.now() + 850;
    const r = await request(base + path, {...options, redirect:'error', signal:AbortSignal.timeout(8000)});
    if (r.status === 401) expires = 0;
    if (r.status === 429) {
      const seconds = Number(r.headers.get('retry-after')) || 60;
      next = Date.now() + Math.max(seconds, 1) * 1000;
    }
    if (!r.ok) throw Error('guesty-' + r.status);
    if (r.status === 204) return;
    const result = await r.json();
    return result.data ?? result;
  }
  return async (path, body) => {
    if (Date.now() >= expires) {
      const auth = await api('/oauth2/token', {method:'POST', body:new URLSearchParams({
        grant_type:'client_credentials',scope:'open-api',
        client_id:env.GUESTY_CLIENT_ID,client_secret:env.GUESTY_CLIENT_SECRET
      })});
      token = auth.access_token;
      if (!token) throw Error('guesty-auth');
      expires = Date.now() + (auth.expires_in - 300) * 1000;
    }
    return api('/v1' + path, {
      headers:{authorization:'Bearer ' + token, 'content-type':'application/json'},
      ...(body && {method:'POST', body:JSON.stringify(body)})
    });
  };
}

async function subscribe(api) {
  const hooks = await api('/webhooks');
  const existing = hooks.filter(h => h.url === endpoint);
  if (!existing.length) await api('/webhooks', {url:endpoint, events:[EVENT]});
  else if (existing.length !== 1 || !existing[0].events?.includes(EVENT) || existing[0].disabled)
    throw Error('subscription-conflict');
  const result = await api('/webhooks-v2/secret?url=' + encodeURIComponent(endpoint));
  const secret = result?.secret || result?.key || result;
  if (typeof secret !== 'string' || !secret.startsWith('whsec_')) throw Error('missing-signing-key');
  return secret;
}

async function send(mail, key, env, request = fetch) {
  const response = await request('https://api.resend.com/emails', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
    headers:{authorization:'Bearer ' + env.RESEND_API_KEY, 'content-type':'application/json',
      'Idempotency-Key':'guesty-' + key}, body:JSON.stringify(mail)
  });
  if (!response.ok) throw Error('email-' + response.status);
  if (!(await response.json()).id) throw Error('email-unconfirmed');
}
module.exports = {guesty, subscribe, send, endpoint};
