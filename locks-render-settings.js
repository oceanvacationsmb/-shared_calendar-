const TARGET = 'https://ocean-pricing.onrender.com';
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const fields = ['GUESTY_CLIENT_ID', 'GUESTY_CLIENT_SECRET'];

function createLocksRenderSettings({ request, serviceId = '' }) {
  let resolved, pendingDeploy, busy = false;
  async function call(path, options) {
    try { return await request(path, options); }
    catch (error) { throw fail(503, `Render request failed (${Number(error.statusCode) || 503}). Check the server's Render connection and permissions.`); }
  }
  function matches(service) {
    try { return service.type === 'web_service' && new URL(service.serviceDetails?.url).origin === TARGET; }
    catch { return false; }
  }
  async function target() {
    if (resolved) return resolved;
    if (serviceId) {
      if (!/^srv-[a-z0-9]+$/.test(serviceId)) throw fail(500, 'Invalid locks backend service configuration.');
      const result = await call(`/services/${serviceId}`);
      const service = result.service || result;
      if (!matches(service) || service.id !== serviceId) throw fail(409, 'Configured service is not the Ocean Pricing backend. No credentials were changed.');
      return resolved = service.id;
    }
    const found = new Set(); let cursor = '';
    for (let page = 0; page < 20; page++) {
      const query = new URLSearchParams({ limit: '100', includePreviews: 'false' });
      if (cursor) query.set('cursor', cursor);
      const rows = await call('/services?' + query);
      if (!Array.isArray(rows)) throw fail(503, 'Render returned an unrecognized service directory.');
      for (const row of rows) if (matches(row.service) && /^srv-[a-z0-9]+$/.test(row.service.id)) found.add(row.service.id);
      if (rows.length < 100) {
        if (found.size !== 1) throw fail(409, 'Could not uniquely locate the Ocean Pricing backend. Check the Render connection permissions. No credentials were changed.');
        return resolved = [...found][0];
      }
      const next = rows.at(-1)?.cursor;
      if (!next || next === cursor) throw fail(503, 'Render service pagination could not be verified.');
      cursor = next;
    }
    throw fail(503, 'Render service lookup did not finish. No credentials were changed.');
  }
  async function status() {
    const id = await target();
    let deployStatus = null;
    if (pendingDeploy) {
      const result = await call(`/services/${id}/deploys/${encodeURIComponent(pendingDeploy)}`);
      deployStatus = result.status || result.deploy?.status || 'unknown';
      if (['live', 'deactivated', 'build_failed', 'update_failed', 'pre_deploy_failed', 'canceled'].includes(deployStatus)) pendingDeploy = null;
    }
    return { ok: true, backend: TARGET, renderConfigured: true, deploying: Boolean(pendingDeploy), deployStatus };
  }
  async function update(input) {
    if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).some(key => !fields.includes(key))) throw fail(400, 'Only Guesty Client ID and Client Secret can be updated here.');
    const values = fields.map(key => input[key]);
    if (values.some(value => typeof value !== 'string' || !value.trim() || value.length > 5000 || /[\r\n\0]/.test(value))) throw fail(400, 'Enter both new Guesty credentials as single-line text.');
    if (busy) throw fail(409, 'Another locks API update is in progress.');
    busy = true; const saved = [];
    try {
      if ((await status()).deploying) throw fail(409, 'The previous backend deployment is still running.');
      const id = await target();
      for (let i = 0; i < fields.length; i++) {
        await call(`/services/${id}/env-vars/${fields[i]}`, { method: 'PUT', body: JSON.stringify({ value: values[i].trim() }) });
        saved.push(fields[i]);
      }
      const result = await call(`/services/${id}/deploys`, { method: 'POST', body: JSON.stringify({ clearCache: 'do_not_clear' }) });
      const deployId = result?.id || result?.deploy?.id;
      if (!/^dep-[a-z0-9]+$/.test(deployId || '')) throw fail(503, 'Render did not confirm a deployment ID.');
      pendingDeploy = deployId;
      return { ok: true, backend: TARGET, changed: saved, deployStarted: true, deploying: true };
    } catch (error) {
      if (!saved.length) throw error;
      throw fail(503, `Saved ${saved.join(', ')} in Render, but activation is not confirmed. Check backend deployment status before retrying.`);
    } finally { values.fill(''); busy = false; }
  }
  return { status, update };
}

function mountLocksRenderSettings(app, requireAdmin, manager) {
  const originAllowed = (req, res, next) => {
    const origin = req.get('origin');
    if (origin && !['https://oceanvacationsmb.github.io', 'https://shared-calendar-api.onrender.com'].includes(origin)) return res.status(403).json({ ok: false, message: 'Settings origin is not allowed.' });
    next();
  };
  for (const [method, action] of [['get', () => manager.status()], ['post', req => manager.update(req.body)]]) {
    app[method]('/api/settings/locks-env', originAllowed, requireAdmin, async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try { res.json(await action(req)); }
      catch (error) { res.status(error.statusCode || 503).json({ ok: false, message: error.message || 'Locks API update failed.' }); }
    });
  }
}
module.exports = { createLocksRenderSettings, mountLocksRenderSettings };
