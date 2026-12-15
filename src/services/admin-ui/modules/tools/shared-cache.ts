/**
 * In-memory cache with a time-to-live and shared in-flight loads (Sprint 75, technical-architecture.md 4.5).
 *
 *  - a value the caller marks cacheable is kept for `ttlMs`; anything else is not kept, so the next call retries;
 *  - concurrent calls for one key share a single load;
 *  - `refresh` skips a stored value and replaces it (and does not join a load that started before the refresh).
 *
 * Nothing is persisted: a restart empties it.
 */
export interface SharedCacheOptions<V> {
  ttlMs: number;
  /** Only values for which this returns true are stored. */
  isCacheable: (value: V) => boolean;
  now?: () => number;
}

interface Entry<V> {
  value: V;
  storedAt: number;
}

export class SharedCache<V> {
  private readonly entries = new Map<string, Entry<V>>();
  private readonly inflight = new Map<string, Promise<V>>();
  private readonly now: () => number;

  constructor(private readonly options: SharedCacheOptions<V>) {
    this.now = options.now ?? Date.now;
  }

  /** Returns the value and whether it came from the store. A joined in-flight load counts as not from the store. */
  async get(key: string, load: () => Promise<V>, refresh = false): Promise<{ value: V; fromCache: boolean }> {
    if (!refresh) {
      const entry = this.entries.get(key);
      if (entry && this.now() - entry.storedAt < this.options.ttlMs) return { value: entry.value, fromCache: true };
      if (entry) this.entries.delete(key);
      const running = this.inflight.get(key);
      if (running) return { value: await running, fromCache: false };
    }
    const started = (async () => {
      const value = await load();
      if (this.options.isCacheable(value)) this.entries.set(key, { value, storedAt: this.now() });
      else this.entries.delete(key);
      return value;
    })();
    this.inflight.set(key, started);
    try {
      return { value: await started, fromCache: false };
    } finally {
      // A newer load (started by a refresh) may own the slot; leave it.
      if (this.inflight.get(key) === started) this.inflight.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

/** Runs at most `limit` tasks at a time; the rest wait in arrival order. */
export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}
