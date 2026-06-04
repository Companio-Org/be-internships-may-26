function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function withRetry(fn, retries = 3) {
  let delay = 50;

  for (let i = 0; i < retries; i++) {
    try {
      return fn();
    } catch (err) {
      if (err.code !== 'SQLITE_BUSY') {
        throw err;
      }

      if (i === retries - 1) {
        throw err;
      }

      const jitter = Math.floor(Math.random() * 25);

      await sleep(delay + jitter);

      delay *= 2;
    }
  }
}