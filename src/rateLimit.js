/**
 * SQLite-backed rate limiter and temporary lockout helper.
 */
function createRateLimiter(sqlite, nowFn = () => new Date()) {
  const getStmt = sqlite.prepare('SELECT hits, window_start_ms, blocked_until_ms FROM rate_limits WHERE scope_key = ?');
  const upsertStmt = sqlite.prepare(`
    INSERT INTO rate_limits (scope_key, hits, window_start_ms, blocked_until_ms)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(scope_key) DO UPDATE SET
      hits = excluded.hits,
      window_start_ms = excluded.window_start_ms,
      blocked_until_ms = excluded.blocked_until_ms
  `);
  const deleteStmt = sqlite.prepare('DELETE FROM rate_limits WHERE scope_key = ?');
  const pruneStmt = sqlite.prepare('DELETE FROM rate_limits WHERE blocked_until_ms <= ? AND window_start_ms <= ?');

  let opCount = 0;

  function nowMs() {
    return nowFn().getTime();
  }

  function maybePrune(ts) {
    opCount += 1;
    if (opCount % 100 === 0) {
      pruneStmt.run(ts, ts - 24 * 3600 * 1000);
    }
  }

  /**
   * Check whether a scope key is currently locked out without incrementing hits.
   */
  function check(scopeKey) {
    const ts = nowMs();
    maybePrune(ts);
    const row = getStmt.get(scopeKey);
    if (!row) return { allowed: true, retryAfterSec: 0 };
    if (row.blocked_until_ms > ts) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((row.blocked_until_ms - ts) / 1000)),
      };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  /**
   * Record one attempt/hit and lock out if threshold in window is exceeded.
   */
  function consume(scopeKey, { maxHits, windowMs, blockMs }) {
    const ts = nowMs();
    maybePrune(ts);
    const row = getStmt.get(scopeKey);
    if (row && row.blocked_until_ms > ts) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((row.blocked_until_ms - ts) / 1000)),
      };
    }
    const inWindow = row && (ts - row.window_start_ms) < windowMs;
    const hits = inWindow ? row.hits + 1 : 1;
    const windowStart = inWindow ? row.window_start_ms : ts;
    let blockedUntil = 0;
    if (hits >= maxHits) {
      blockedUntil = ts + blockMs;
    }
    upsertStmt.run(scopeKey, hits, windowStart, blockedUntil);
    if (hits > maxHits) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil(blockMs / 1000)),
      };
    }
    return { allowed: true, remaining: Math.max(0, maxHits - hits), retryAfterSec: 0 };
  }

  function reset(scopeKey) {
    deleteStmt.run(scopeKey);
  }

  return { check, consume, reset };
}

module.exports = { createRateLimiter };
