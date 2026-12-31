const { createHash } = require('node:crypto');
const EVENT = 'reservation.messageReceived';
const SUBJECT = 'OCEAN GUESTY NEW MESSAGE';
const TO = 'oceanvacationsmb@gmail.com';
const hash = value => createHash('sha256').update(value).digest('hex');
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
const key = obj => id(obj?._id) || id(obj?.id);
const listing = obj => id(obj?.listingId) || key(obj?.listing);
const automated = m => m.isAutomatic || m.isAutomated || m.isFromMigration || m.isImported ||
  m.isHistorical || m.automationId || m.isAutoReply || m.direction === 'outgoing' ||
  ['note','log','system'].includes(m.module?.type || m.module);

// Only retain Guesty-hosted inbox URLs for this conversation. Drop query strings.
function conversationLink(value, cid) {
  if (!cid || typeof value !== 'string') return;
  try {
    const url = new URL(value.replace('{id}', cid));
    if (url.origin === 'https://app.guesty.com' && url.pathname.startsWith('/inbox/') &&
        url.pathname.split('/').includes(cid)) return url.origin + url.pathname;
  } catch { /* optional */ }
}

function listingFor(c, reservation) {
  const rows = c.meta?.reservations || [];
  if (!Array.isArray(rows)) return;
  if (reservation) return listing(rows.find(r => key(r) === reservation));
  const ids = new Set(rows.map(listing));
  if (ids.size === 1) return [...ids][0];
}

// Never persist the raw thread, message, sender or guest profile.
function extract(payload, now = Date.now()) {
  if (payload?.event !== EVENT) return;
  const c = payload.conversation || {};
  const m = payload.message || {};
  const cid = key(c) || id(payload.conversationId) || id(m.conversationId);
  const rid = id(payload.reservationId) || id(m.reservationId);
  const mid = id(m.postId) || key(m) || id(payload.messageId);
  const time = Date.parse(m.createdAt || m.sentAt);
  const who = c.conversationWith || payload.conversationWith || c.type;
  if (automated(m) || payload.isAutomatic || payload.isHistorical || payload.isFromMigration || payload.isImported ||
      (who && who.toLowerCase() !== 'guest') ||
      (m.type && m.type !== 'fromGuest') || m.from?.type === 'user') return;
  if (Number.isFinite(time) && !fresh(time, now)) return;
  return { cid, rid, mid, link: conversationLink(c.url || payload.conversationUrl, cid),
    time: Number.isFinite(time) ? time : null,
    lid: listing(m) || listing(payload) || listing(c) || listingFor(c, rid),
    guest: who?.toLowerCase() === 'guest', inbound: m.type === 'fromGuest',
    checkPost: m.isAutomatic !== false };
}

function fresh(time, now) {
  return time >= now - 3600000 && time <= now + 300000;
}

async function findPost(get, cid, mid, time) {
  let cursor = '';
  for (let page = 0; page < 5; page++) {
    const data = await get('/communication/conversations/' + cid + '/posts' +
      (cursor ? '?cursorAfter=' + encodeURIComponent(cursor) : ''));
    const posts = data.posts || [];
    const matches = posts.filter(p => mid ? key(p) === mid || p.postId === mid :
      Date.parse(p.createdAt) === time);
    if (matches.length === 1) return matches[0];
    cursor = data.cursor?.after;
    if (matches.length || !cursor || (!mid && Date.parse(posts.at(-1)?.createdAt) < time)) break;
  }
  throw Error('post-unresolved');
}

async function resolve(details, get, received, sender, linkTemplate) {
  let {cid, rid, mid, time, lid, link, guest, inbound, checkPost} = details;
  if (!cid || (!mid && !time)) throw Error('missing-identity');
  if (!guest || !lid) {
    const c = await get('/communication/conversations/' + cid);
    const who = c.conversationWith || c.type;
    if (who && who.toLowerCase() !== 'guest') return;
    guest ||= who?.toLowerCase() === 'guest' || !!key(c.meta?.guest);
    link ||= conversationLink(c.url, cid);
    lid ||= listing(c) || listing(c.meta) || listingFor(c, rid);
  }
  if (!guest) throw Error('unknown-conversation');
  if (!mid || !inbound || !time || checkPost) {
    const p = await findPost(get, cid, mid, time);
    if (automated(p) || (p.from?.type && p.from.type.toLowerCase() !== 'guest') ||
        (p.type && p.type !== 'fromGuest')) return;
    if (!inbound && p.type !== 'fromGuest' && p.from?.type?.toLowerCase() !== 'guest')
      throw Error('unknown-sender');
    mid = id(p.postId) || key(p) || mid;
    time = Date.parse(p.createdAt) || time;
    rid ||= id(p.reservationId);
    lid = listing(p) || lid;
  }
  if (!lid && rid) {
    const reservations = await get('/reservations-v3?reservationIds=' + rid);
    const row = reservations.find(r => key(r) === rid);
    const units = new Set((row?.stay || []).map(s => id(s.unitId) || id(s.unitTypeId)));
    if (units.size === 1) lid = [...units][0];
  }
  if (!mid || !lid || !time) throw Error('missing-metadata');
  if (!fresh(time, received)) return;
  const property = await get('/listings/' + lid + '?fields=_id%20nickname%20active');
  if (typeof property.active !== 'boolean') throw Error('missing-metadata');
  if (!property.active) return;
  const nickname = String(property.nickname || lid).replace(/[\r\n]/g,' ')
    .replace(/\d(?:[ ().+-]*\d){6,}/g,'[redacted]').slice(0,100);
  const lines = ['Listing: ' + nickname, 'Received: ' + new Date(time).toISOString(),
    'Conversation: ' + cid];
  if (rid) lines.push('Reservation: ' + rid);
  link ||= conversationLink(linkTemplate, cid);
  if (link) lines.push(link);
  return {message_key: hash(cid + ':' + mid),
    mail: {from: sender, to: [TO], subject: SUBJECT, text: lines.join('\n')}};
}

module.exports = { EVENT, hash, extract, resolve };
