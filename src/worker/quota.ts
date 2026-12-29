// Minimal subset of the Cloudflare binding used by the production entry point.
export interface QuotaNamespace {
  getByName(name: string): { fetch(url: string, init: RequestInit): Promise<Response> };
}

interface QuotaState {
  storage: {
    sql: { exec(query: string, ...args: (string | number)[]): Iterable<unknown> };
    getAlarm(): Promise<number | null>;
    setAlarm(at: number): Promise<void>;
  };
}

export class SharedQuota {
  constructor(private readonly state: QuotaState) {
    const { sql } = state.storage;
    sql.exec(
      'CREATE TABLE IF NOT EXISTS counters (id TEXT PRIMARY KEY, used INTEGER, expires INTEGER)'
    );
    sql.exec('CREATE INDEX IF NOT EXISTS expiry ON counters(expires)');
  }

  async fetch(request: Request): Promise<Response> {
    const { key, limit, windowMs } = (await request.json()) as {
      key: string;
      limit: number;
      windowMs: number;
    };
    if (limit <= 0) return Response.json(false);
    const now = Date.now();
    const storage = this.state.storage;
    // One conditional write prevents concurrent requests from exceeding the limit.
    const rows = storage.sql.exec(
      `INSERT INTO counters VALUES (?, 1, ?)
       ON CONFLICT(id) DO UPDATE SET
         used = CASE WHEN expires <= ? THEN 1 ELSE used + 1 END,
         expires = CASE WHEN expires <= ? THEN excluded.expires ELSE expires END
       WHERE expires <= ? OR used < ? RETURNING used`,
      key,
      now + windowMs,
      now,
      now,
      now,
      limit
    );
    const accepted = Array.from(rows).length === 1;
    if (accepted && (await storage.getAlarm()) === null) await storage.setAlarm(now + 60_000);
    return Response.json(accepted);
  }

  async alarm(): Promise<void> {
    const storage = this.state.storage;
    storage.sql.exec('DELETE FROM counters WHERE expires <= ?', Date.now());
    const [next] = storage.sql.exec('SELECT MIN(expires) AS expiry FROM counters') as Iterable<{
      expiry: number | null;
    }>;
    if (next?.expiry) await storage.setAlarm(Math.max(Date.now() + 60_000, next.expiry));
  }
}

export function durableQuotaStore(namespace: QuotaNamespace) {
  const stub = namespace.getByName('shared');
  const consume = async (key: string, limit: number, windowMs: number) => {
    const res = await stub.fetch('https://quota.internal/consume', {
      method: 'POST',
      body: JSON.stringify({ key, limit, windowMs })
    });
    if (!res.ok) throw new Error('Quota service unavailable');
    return (await res.json()) === true;
  };
  return {
    tryConsumeRateLimit: consume,
    // The key contains the Pacific calendar date. Keep it through a 25-hour day.
    tryConsumeBudget: (key: string, limit: number) => consume(key, limit, 26 * 60 * 60_000)
  };
}
