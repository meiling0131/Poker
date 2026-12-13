// Store completed values only. Worker requests never share a pending I/O promise.
export function cacheFor(ttl) {
  const values = new WeakMap();
  return async (db, key, load, now = Date.now()) => {
    const hit = values.get(db);
    if (hit && hit.key === key && now >= hit.at && now - hit.at < ttl) return hit.value;
    const value = await load();
    if (!(values.get(db)?.at > now)) values.set(db, { key, at: now, value });
    return value;
  };
}
