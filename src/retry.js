function isTransientDbError(err) {
  return err && (err.code === 'SQLITE_BUSY' || err.message === 'simulated_db_failure');
}

export async function withRetry(fn, { retries = 3, baseDelayMs = 20 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientDbError(err) || attempt === retries) throw err;
      const delay = baseDelayMs * 2 ** attempt + Math.random() * baseDelayMs;
      await new Promise((res) => setTimeout(res, delay));
    }
  }
  throw lastErr;
}

export { isTransientDbError };