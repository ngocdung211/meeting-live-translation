import { handleWorkerRequest } from './index';

// One named SQLite-backed object serializes counters across Worker instances.
export class DunoQuota {
  constructor(state) {
    this.sql = state.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS counters (id TEXT PRIMARY KEY, count INTEGER, expiry INTEGER)');
  }
  async fetch(request) {
    const { id, limit, windowMs } = await request.json();
    const now = Date.now();
    const expiry = (Math.floor(now / windowMs) + 1) * windowMs;
    this.sql.exec('DELETE FROM counters WHERE expiry <= ?', now);
    const allowed = limit > 0 && this.sql.exec(
      'INSERT INTO counters VALUES (?,1,?) ON CONFLICT(id) DO UPDATE SET count=count+1 WHERE count < ? RETURNING count',
      id, expiry, limit
    ).toArray().length === 1;
    return Response.json(allowed);
  }
}

export default {
  async fetch(request, env) {
    try {
      const stub = env.QUOTAS.get(env.QUOTAS.idFromName('duno'));
      async function consume(key, limit, windowMs) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
        const id = btoa(String.fromCharCode(...new Uint8Array(digest)));
        const response = await stub.fetch('https://quota.internal/', {
          method: 'POST', body: JSON.stringify({ id, limit, windowMs })
        });
        return response.ok && (await response.json()) === true;
      }
      return await handleWorkerRequest(request, env, { quotaStore: {
        tryConsumeRateLimit: consume,
        tryConsumeBudget: async (key, limit) =>
          await consume('minute', Number(env.MINUTE_QUOTA_LIMIT), 60000) &&
          await consume(key, limit, 86400000)
      }});
    } catch {
      return Response.json({ok:false, code:'SERVICE_UNAVAILABLE'}, {status:503});
    }
  }
};
