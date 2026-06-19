/**
 * Retry a synchronous function with exponential backoff + full jitter.
 *
 * Only retries transient DB errors (SQLITE_BUSY / simulated_db_failure).
 * Non-transient errors (constraint violations, validation, programming bugs)
 * are re-thrown immediately without any retry.
 *
 * Error classification:
 *   SQLITE_BUSY / simulated_db_failure  → transient, retried
 *   UNIQUE constraint failed            → handled inside upsertSignal, never reaches here
 *   SQLITE_CONSTRAINT (other)           → non-transient, re-thrown immediately
 *   TypeError / ReferenceError etc.     → non-transient, re-thrown immediately
 *
 * @param {Function} fn           - Synchronous function to call
 * @param {Object}   opts
 * @param {number}   opts.maxRetries   - Max number of retry attempts after first failure (default: 3)
 * @param {number}   opts.baseMs       - Base delay in ms (default: 50)
 * @param {number}   opts.maxDelayMs   - Upper cap on delay in ms (default: 400)
 * @param {object}   opts.logger       - Optional pino/fastify logger for retry events
 * @returns {Promise<*>} Resolves with the return value of fn()
 */
export async function withRetry(fn, { maxRetries = 3, baseMs = 50, maxDelayMs = 400, logger = null } = {}) {
  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return fn();
    } catch (e) {
      lastError = e;

      // Only retry transient DB failures
      const isTransient =
        e.code === 'SQLITE_BUSY' ||
        (e.message && e.message.includes('simulated_db_failure'));

      if (!isTransient || attempt === maxRetries) {
        if (isTransient && attempt === maxRetries && logger) {
          logger.error(
            { attempts: maxRetries + 1, errorCode: e.code, errorMsg: e.message },
            'db_retry_exhausted'
          );
        }
        throw e;
      }

      // Exponential backoff: baseMs * 2^attempt, capped at maxDelayMs
      const expDelay = Math.min(baseMs * Math.pow(2, attempt), maxDelayMs);
      // Full jitter: random between 0 and expDelay (avoids thundering herd)
      const delay = Math.random() * expDelay;

      if (logger) {
        logger.warn(
          { attempt: attempt + 1, maxRetries, delayMs: Math.round(delay), errorCode: e.code },
          'db_retry_attempt'
        );
      }

      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}
