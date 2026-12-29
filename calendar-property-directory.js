function mergeProperties(properties, directory, start, end, buildDays) {
  const merged = new Map(properties.map(property => [property.listingId, property]));
  for (const row of directory) {
    if (!row || typeof row.listingId !== 'string' || !row.nickname || merged.has(row.listingId)) continue;
    merged.set(row.listingId, { listingId: row.listingId, nickname: row.nickname, name: row.nickname,
      city: row.city || '', listingCity: row.city || '', bookings: [], days: buildDays([], start, end) });
  }
  return [...merged.values()].sort((a, b) => String(a.nickname).localeCompare(String(b.nickname)));
}
module.exports = { mergeProperties };
