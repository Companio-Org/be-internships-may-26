const INITIAL_DELAY_MS = 100;
const MAX_JITTER_MS = 50;

function sleep(ms) {
  return new Promise(resolve =>
    setTimeout(resolve, ms)
  );
}

export async function retry(
  operation,
  maxRetries = 3
) {
  let delay = INITIAL_DELAY_MS;

  for (
    let attempt = 0;
    attempt <= maxRetries;
    attempt++
  ) {
    try {
      return await operation();
    } catch (err) {

      const transient =
        err.code === 'SQLITE_BUSY' ||
        err.message?.includes(
          'simulated_db_failure'
        );

      if (
        !transient ||
        attempt === maxRetries
      ) {
        throw err;
      }

      const jitter =
        Math.floor(
          Math.random() *
          MAX_JITTER_MS
        );

      await sleep(delay + jitter);

      delay *= 2;
    }
  }
}