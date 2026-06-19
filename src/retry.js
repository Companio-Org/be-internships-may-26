const MAX_RETRIES = 3;
const BASE_DELAY_MS = 50;
const MAX_DELAY_MS = 1000;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function jitter(ms) {
  return ms + Math.random() * ms * 0.3;
}

export async function withRetry(fn, maxRetries = MAX_RETRIES) {
  let lastError;
  
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      
      if (!isRetriable(error) || attempt === maxRetries) {
        throw error;
      }
      
      const delay = Math.min(BASE_DELAY_MS * Math.pow(2, attempt), MAX_DELAY_MS);
      await sleep(jitter(delay));
    }
  }
  
  throw lastError;
}

function isRetriable(error) {
  if (!error) return false;
  
  const retriableCodes = ['SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_IOERR'];
  if (retriableCodes.includes(error.code)) return true;
  
  if (error.message && error.message.includes('simulated_db_failure')) return true;
  
  return false;
}
