const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocksRenderSettings, mountLocksRenderSettings } = require('./locks-render-settings');
const service = { id: 'srv-pricing123', type: 'web_service', serviceDetails: { url: 'https://ocean-pricing.onrender.com' } };
const credentials = { GUESTY_CLIENT_ID: 'test-private-client', GUESTY_CLIENT_SECRET: 'test-private-secret' };

test('locks settings discovers the exact backend and changes only its two Guesty variables', async () => {
  const calls = [];
  const manager = createLocksRenderSettings({ request: async (path, options) => {
    calls.push({ path, options });
    if (path.startsWith('/services?')) return [{ service }, { service: { ...service, id: 'srv-calendar', serviceDetails: { url: 'https://shared-calendar-api.onrender.com' } } }];
    if (path.endsWith('/deploys')) return { id: 'dep-test123' };
    if (path.includes('/deploys/')) return { status: 'live' };
    return {};
  } });
  const result = await manager.update(credentials);
  assert.deepEqual(calls.filter(row => row.options?.method === 'PUT').map(row => row.path), ['/services/srv-pricing123/env-vars/GUESTY_CLIENT_ID', '/services/srv-pricing123/env-vars/GUESTY_CLIENT_SECRET']);
  assert.equal(calls.filter(row => row.options?.method === 'POST').length, 1);
  assert.equal(result.deployStarted, true);
  assert.equal(JSON.stringify(result).includes('test-private-'), false);
  assert.equal((await manager.status()).deployStatus, 'live');
});

test('invalid inputs and a wrong configured backend cause no writes', async () => {
  const calls = [];
  const manager = createLocksRenderSettings({ serviceId: 'srv-other', request: async (path, options) => { calls.push({ path, options }); return { id: 'srv-other', type: 'web_service', serviceDetails: { url: 'https://other.onrender.com' } }; } });
  for (const input of [{}, { ...credentials, ADMIN_PASSWORD: 'bad' }, { ...credentials, GUESTY_CLIENT_SECRET: 'line\nbreak' }, { GUESTY_CLIENT_ID: 'only-one' }]) await assert.rejects(manager.update(input), error => error.statusCode === 400);
  assert.equal(calls.length, 0);
  await assert.rejects(manager.update(credentials), /not the Ocean Pricing/);
  assert.equal(calls.some(row => row.options?.method), false);
});

test('partial failures name saved variables but never return Render errors or submitted credentials', async () => {
  let writes = 0;
  const manager = createLocksRenderSettings({ request: async (path, options) => {
    if (!options) return [{ service }];
    writes++;
    if (writes === 2) throw Object.assign(Error('Echo test-private-secret'), { statusCode: 403 });
    return {};
  } });
  await assert.rejects(manager.update(credentials), error => {
    assert.match(error.message, /Saved GUESTY_CLIENT_ID/);
    assert.equal(error.message.includes('test-private'), false);
    return true;
  });
  assert.equal(writes, 2);
});

test('busy and running-deployment protections prevent repeated saves', async () => {
  let release, writes = 0;
  const wait = new Promise(resolve => { release = resolve; });
  const manager = createLocksRenderSettings({ request: async (path, options) => {
    if (path.startsWith('/services?')) { await wait; return [{ service }]; }
    if (options?.method === 'PUT') { writes++; return {}; }
    if (path.endsWith('/deploys')) return { id: 'dep-test123' };
    return { status: 'build_in_progress' };
  } });
  const first = manager.update(credentials);
  await assert.rejects(manager.update(credentials), /in progress/);
  release(); await first;
  await assert.rejects(manager.update(credentials), /still running/);
  assert.equal(writes, 2);
});

test('automatic service lookup refuses ambiguous and incomplete directories', async () => {
  const ambiguous = createLocksRenderSettings({ request: async () => [{ service }, { service: { ...service, id: 'srv-duplicate' } }] });
  await assert.rejects(ambiguous.status(), /uniquely locate/);
  const incomplete = createLocksRenderSettings({ request: async () => Array.from({ length: 100 }, () => ({ service })) });
  await assert.rejects(incomplete.status(), /pagination/);
});

test('settings routes retain admin authentication and block unrelated origins', async () => {
  const routes = [], gate = () => {};
  mountLocksRenderSettings({ get(path, ...handlers) { routes.push({ path, handlers }); }, post(path, ...handlers) { routes.push({ path, handlers }); } }, gate, { status: async () => ({ ok: true }), update: async () => ({ ok: true }) });
  for (const route of routes) {
    assert.equal(route.handlers[1], gate);
    const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; }, set() {} };
    let next = false;
    route.handlers[0]({ get: () => 'https://untrusted.example' }, res, () => { next = true; });
    assert.equal(res.code, 403); assert.equal(next, false);
    await route.handlers[2]({ body: credentials }, res);
    assert.deepEqual(res.body, { ok: true });
  }
});

test('actual HTTP route requires the existing settings admin key and does not leak credentials', async () => {
  const names = ['SETTINGS_ADMIN_KEY', 'RENDER_API_KEY', 'TASK_STORAGE', 'RENDER_LOCKS_SERVICE_ID', 'RENDER_OCEAN_PRICING_SERVICE_ID'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  process.env.SETTINGS_ADMIN_KEY = 'test-settings-admin'; process.env.RENDER_API_KEY = 'test-render-management'; process.env.TASK_STORAGE = '';
  delete process.env.RENDER_LOCKS_SERVICE_ID; delete process.env.RENDER_OCEAN_PRICING_SERVICE_ID;
  const nativeFetch = global.fetch, requests = [];
  global.fetch = async (url, options) => {
    const parsed = new URL(url);
    if (parsed.hostname === '127.0.0.1') return nativeFetch(url, options);
    assert.equal(parsed.origin, 'https://api.render.com'); requests.push({ path: parsed.pathname, options });
    if (parsed.pathname === '/v1/services') return Response.json([{ service }]);
    if (parsed.pathname.endsWith('/deploys')) return Response.json({ id: 'dep-http123' });
    return Response.json({});
  };
  let server;
  try {
    const { app } = require('./server');
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/settings/locks-env`;
    assert.equal((await fetch(url)).status, 401); assert.equal(requests.length, 0);
    const headers = { 'x-settings-admin-key': 'test-settings-admin', 'content-type': 'application/json', origin: 'https://untrusted.example' };
    assert.equal((await fetch(url, { method: 'POST', headers, body: JSON.stringify(credentials) })).status, 403); assert.equal(requests.length, 0);
    headers.origin = 'https://oceanvacationsmb.github.io';
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(credentials) });
    assert.equal(response.status, 200);
    const body = await response.text(); assert.equal(body.includes('test-private'), false); assert.equal(body.includes('test-render'), false);
    assert.equal(requests.filter(row => row.options?.method === 'PUT').length, 2);
    assert.equal(requests.some(row => /GAPS|LOCKS_API_COOKIE|LOCKS_API_BEARER/.test(row.path)), false);
  } finally {
    global.fetch = nativeFetch;
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    for (const name of names) if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name];
  }
});
