import { createHash } from "node:crypto";

export interface CacheEntry<T> {
  readonly value: T;
  readonly storedAt: number;
}

export class MemoryCache<T> {
  private readonly map = new Map<string, CacheEntry<T>>();
  private readonly max: number;
  private readonly ttlMs: number;

  constructor(max = 200, ttlMs = 30 * 60 * 1000) {
    this.max = max;
    this.ttlMs = ttlMs;
  }

  get(key: string, now = Date.now()): T | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (now - entry.storedAt > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh LRU order.
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, now = Date.now()): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, storedAt: now });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

export function cacheKey(parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
