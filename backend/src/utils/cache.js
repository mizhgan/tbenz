/**
 * Wraps an async function with a TTL cache that also dedupes concurrent
 * calls sharing the same key (an in-flight call is awaited and reused
 * rather than re-run) - needed because the reports page fires several
 * requests in parallel that internally call the same underlying query
 * with identical arguments.
 *
 * Expired entries are swept out (at most once per TTL) rather than only
 * ever being overwritten by a repeat of the same key - most keys here embed
 * a timestamp (`at`, `from`/`to`) and never repeat, so without the sweep
 * every result ever computed stayed referenced forever. That leaked the
 * backend's heap up to its ~2GB limit and OOM-crashed it every 1-5 days.
 */
function memoizeAsync(fn, { ttlMs, keyFn }) {
  const entries = new Map(); // key -> { expiresAt, promise }
  let nextSweepAt = 0;

  function sweepExpired(now) {
    if (now < nextSweepAt) return;
    nextSweepAt = now + ttlMs;
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(key);
    }
  }

  async function wrapped(...args) {
    const key = keyFn(...args);
    const now = Date.now();
    const existing = entries.get(key);
    if (existing && existing.expiresAt > now) {
      return existing.promise;
    }

    sweepExpired(now);

    const promise = Promise.resolve().then(() => fn(...args));
    entries.set(key, { expiresAt: now + ttlMs, promise });
    promise.catch(() => entries.delete(key));
    return promise;
  }

  return wrapped;
}

module.exports = { memoizeAsync };
