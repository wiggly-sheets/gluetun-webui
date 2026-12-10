// Small TTL cache for read-through lookups.
// get(key, fetchFn, ttlMs) always returns a Promise: fresh data, one shared in-flight
// promise, stale data while a refresh runs (staleWhileRevalidate), or null during a
// negative-cache window. peek(key) reads the last known value synchronously.
function createCache({ ttlMs = 0, staleWhileRevalidate = false, negativeTtlMs = 0, maxEntries = Infinity, now = Date.now, onError } = {}) {
  const entries = new Map();

  function notifyError(err, key) {
    try { if (onError) onError(err, key); } catch { /* onError must never break cache flow */ }
  }

  function store(key, value) {
    entries.set(key, value);
    if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  }

  // Last known value, fresh or stale, without starting a fetch. For synchronous readers
  // (a card builder) that show optional data and let the next get() refresh it.
  // Returns undefined when no value has ever been stored; during a fail window peek still
  // returns the stale value (when one exists), where get() returns null.
  function peek(key) {
    const entry = entries.get(key);
    return entry && 'data' in entry ? entry.data : undefined;
  }

  function get(key, fetchFn, entryTtlMs = ttlMs) {
    const entry = entries.get(key);
    if (entry?.pending) return entry.pending;
    if (entry?.failUntil > now()) return Promise.resolve(null);
    if (entry && entry.expires > now()) return Promise.resolve(entry.data);

    if (staleWhileRevalidate && entry && 'data' in entry) {
      if (!entry.refreshing) {
        entry.refreshing = true;
        Promise.resolve()
          .then(fetchFn)
          // Store only while this entry is still current: a delete during the refresh
          // must not let the late success resurrect the key.
          .then(data => { if (entries.get(key) === entry) store(key, { data, expires: now() + entryTtlMs }); })
          .catch(err => {
            notifyError(err, key);
            // Keep the stale value; a retry waits for the fail window instead of every call.
            entry.refreshing = false;
            if (negativeTtlMs > 0) entry.failUntil = now() + negativeTtlMs;
          });
      }
      return Promise.resolve(entry.data);
    }

    const pending = Promise.resolve()
      .then(fetchFn)
      .then(data => {
        // Store only while this fetch is still the current pending entry: a deleteIf
        // during the fetch must not let the late success resurrect the key.
        if (entries.get(key)?.pending === pending) store(key, { data, expires: now() + entryTtlMs });
        return data;
      })
      .catch(err => {
        notifyError(err, key);
        if (negativeTtlMs > 0) {
          store(key, { failUntil: now() + negativeTtlMs });
        } else {
          deleteIf(key, pending);
        }
        throw err;
      });
    store(key, { pending });
    return pending;
  }

  function remove(key) { entries.delete(key); }

  // Delete only when the stored entry is still the expected pending promise or value,
  // so a late failure cannot evict a newer entry stored under the same key.
  function deleteIf(key, expected) {
    const entry = entries.get(key);
    if (entry && expected !== undefined && (entry.pending === expected || entry.data === expected)) {
      return entries.delete(key);
    }
    return false;
  }

  return { get, peek, delete: remove, deleteIf };
}

module.exports = { createCache };
