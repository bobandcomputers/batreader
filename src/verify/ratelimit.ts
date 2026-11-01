/** Per-domain rate limiting + bounded concurrency. Failures here are non-fatal. */

const MIN_INTERVAL_MS = 800;          // polite default per domain
const MAX_CONCURRENT_PER_DOMAIN = 2;

interface DomainState {
  last?: number;
  inFlight: number;
  chain: Promise<unknown>;
}

const domains = new Map<string, DomainState>();

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return 'unknown';
  }
}

/** Serialize requests per domain with a min interval; returns release(). */
export function withDomainSlot<T>(url: string, fn: () => Promise<T>): Promise<T> {
  const d = domainOf(url);
  let st = domains.get(d);
  if (!st) {
    st = { inFlight: 0, chain: Promise.resolve() };
    domains.set(d, st);
  }
  const run = async (): Promise<T> => {
    // wait until a slot + interval is free
    for (;;) {
      if (st.inFlight < MAX_CONCURRENT_PER_DOMAIN && (st.last === undefined || Date.now() - st.last >= MIN_INTERVAL_MS)) break;
      const wait = st.last !== undefined ? MIN_INTERVAL_MS - (Date.now() - st.last) : 50;
      await new Promise((r) => setTimeout(r, Math.max(20, Math.min(wait, 750))));
    }
    st.inFlight++;
    st.last = Date.now();
    try {
      return await fn();
    } finally {
      st.inFlight--;
    }
  };
  const chained = st.chain.then(run, run);
  st.chain = chained.catch(() => undefined);
  return chained as Promise<T>;
}

/** Tiny concurrency limiter for a fixed pool size. */
export function limit<T>(concurrency: number, items: Array<(slot: number) => Promise<T>>): Promise<Array<T | Error>> {
  const results: Array<T | Error> = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = await items[i](i % concurrency);
      } catch (e) {
        results[i] = e instanceof Error ? e : new Error(String(e));
      }
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker);
  return Promise.all(workers).then(() => results);
}
