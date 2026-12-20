// Bounded retry with backoff for Nym tunnel setup.
//
// Gateway setup occasionally fails (observed in recorded proof runs: 2 of 4
// attempts failed at the gateway, then succeeded on retry). Retrying the
// TUNNEL is safe and stays fail-closed: this helper only ever re-invokes the
// tunnel-setup function it is given. It has no direct-connection fallback of
// any kind — if every attempt fails, it throws and the caller refuses the
// query. Nothing here can contact an RPC endpoint directly.

export const TUNNEL_RETRY = { attempts: 3, backoffMs: [2000, 5000] };

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fn(attemptNumber) -> Promise. onRetry({attempt, attempts, delayMs, error})
// is called before each retry so the UI can show live status.
export async function withRetry(fn, {
  attempts = TUNNEL_RETRY.attempts,
  backoffMs = TUNNEL_RETRY.backoffMs,
  onRetry = null,
  sleep = defaultSleep,
} = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return { value: await fn(attempt), attemptsUsed: attempt };
    } catch (e) {
      lastError = e;
      if (attempt === attempts) break;
      const delayMs = backoffMs[Math.min(attempt - 1, backoffMs.length - 1)] || 0;
      if (onRetry) onRetry({ attempt, attempts, delayMs, error: e });
      if (delayMs > 0) await sleep(delayMs);
    }
  }
  const err = lastError instanceof Error ? lastError : new Error(String(lastError));
  err.attemptsUsed = attempts;
  throw err;
}
