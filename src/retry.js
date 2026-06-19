const TRANSIENT_PATTERNS = ['SQLITE_BUSY', 'simulated_db_failure', 'SQLITE_LOCKED'];

function isTransient(err) {
  if (!err) return false;
  const msg = (err.message || '') + (err.code || '');
  return TRANSIENT_PATTERNS.some((p) => msg.includes(p));
}

/**
 * Execute `fn` with retry on transient failures.
 *
 * @param {() => any} fn          – The function to attempt (sync or async).
 * @param {object}    [opts]
 * @param {number}    [opts.maxRetries=3]  – Maximum retry attempts after first failure.
 * @param {number}    [opts.baseDelay=50]  – Base delay in ms before first retry.
 * @param {number}    [opts.maxDelay=500]  – Cap on computed delay.
 * @returns {Promise<any>}
 */
export async function withRetry(fn, { maxRetries = 3, baseDelay = 50, maxDelay = 500 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return fn();
    } catch (err) {
      if (!isTransient(err)) throw err; // non-transient → fail fast
      lastErr = err;
      if (attempt < maxRetries) {
        const delay = Math.min(baseDelay * 2 ** attempt, maxDelay);
        const jitter = Math.random() * baseDelay;
        await new Promise((r) => setTimeout(r, delay + jitter));
      }
    }
  }
  throw lastErr;
}
