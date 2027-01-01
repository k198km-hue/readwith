/**
 * Free-tier protection: per-IP hourly rate limit, a global daily budget
 * counter, and a small response cache. All live in Workers KV when bound;
 * without a KV binding (unit tests, local preview) an in-memory map keeps the
 * same behaviour for one isolate.
 */

export interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export class MemoryKV implements KVLike {
  private readonly store = new Map<string, { value: string; expiresAt: number }>();

  async get(key: string): Promise<string | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    const ttlMs = (options?.expirationTtl ?? 3600) * 1000;
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  /** Test helper: drop everything. */
  clear(): void {
    this.store.clear();
  }
}

export const RATE_WINDOW_MS = 3_600_000;
export const DEFAULT_RATE_LIMIT_PER_HOUR = 30;
export const DEFAULT_DAILY_BUDGET = 380; // leaves headroom under 500 RPD per Flash Lite model
export const CACHE_TTL_SECONDS = 86_400;

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export async function hitRateLimit(
  kv: KVLike,
  ip: string,
  limit: number,
  nowMs: number,
): Promise<RateLimitResult> {
  const bucket = Math.floor(nowMs / RATE_WINDOW_MS);
  const key = `rl:${ip}:${bucket}`;
  const raw = await kv.get(key);
  const used = Number.parseInt(raw ?? '0', 10) || 0;
  const retryAfterSeconds = Math.max(1, Math.ceil(((bucket + 1) * RATE_WINDOW_MS - nowMs) / 1000));
  if (used >= limit) {
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }
  await kv.put(key, String(used + 1), { expirationTtl: Math.ceil(RATE_WINDOW_MS / 1000) + 300 });
  return { allowed: true, remaining: Math.max(0, limit - used - 1), retryAfterSeconds: 0 };
}

export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export interface BudgetResult {
  allowed: boolean;
  used: number;
  limit: number;
}

/** Count one model call against today's global budget (UTC day). */
export async function takeBudget(kv: KVLike, nowMs: number, dailyLimit: number): Promise<BudgetResult> {
  const key = `budget:${utcDay(nowMs)}`;
  const raw = await kv.get(key);
  const used = Number.parseInt(raw ?? '0', 10) || 0;
  if (used >= dailyLimit) {
    return { allowed: false, used, limit: dailyLimit };
  }
  const next = used + 1;
  await kv.put(key, String(next), { expirationTtl: 172_800 });
  return { allowed: true, used: next, limit: dailyLimit };
}

export async function readJson<T>(kv: KVLike, key: string): Promise<T | null> {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeJson(kv: KVLike, key: string, value: unknown, ttlSeconds: number): Promise<void> {
  await kv.put(key, JSON.stringify(value), { expirationTtl: ttlSeconds });
}

export function parseIntOr(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
