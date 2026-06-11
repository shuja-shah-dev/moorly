import { createHmac } from 'node:crypto';
import { env } from './env.js';

const GENESIS = '0'.repeat(64);

// Key-sorted JSON, so the hash does not depend on jsonb's key order.
const canon = (v) => JSON.stringify(v, (_, x) =>
  x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
    : x);

const digest = (r, prev) => createHmac('sha256', env().auditKey).update([
  r.resource_id, r.seq, r.actor_id ?? '', r.action, r.entity, r.entity_id ?? '',
  canon(r.payload), prev, r.created_at.toISOString(),
].join('\x1f')).digest('hex');

// Call inside withResourceLock(resourceId): the lock is what keeps seq gap-free and the chain linear.
// resourceId null = the system chain (user and sign-in events), written under advisory lock 0.
export async function appendAudit(c, { resourceId = null, actorId = null, action, entity, entityId = null, payload = {} }) {
  const { rows: [last] } = await c.query(
    'SELECT seq, hash FROM audit_log WHERE resource_id IS NOT DISTINCT FROM $1 ORDER BY seq DESC LIMIT 1', [resourceId]);
  const row = {
    resource_id: resourceId, seq: (last?.seq ?? 0) + 1, actor_id: actorId, action, entity,
    entity_id: entityId, payload, created_at: new Date(),
  };
  const prev = last?.hash ?? GENESIS;
  await c.query(
    `INSERT INTO audit_log (resource_id, seq, actor_id, action, entity, entity_id, payload, prev_hash, hash, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [row.resource_id, row.seq, actorId, action, entity, entityId, payload, prev, digest(row, prev), row.created_at]);
}

// ponytail: deleting the newest rows leaves a valid chain; external anchoring of the head hash closes that (plan P2).
export async function verifyAudit(db, resourceId) {
  const { rows } = await db.query('SELECT * FROM audit_log WHERE resource_id IS NOT DISTINCT FROM $1 ORDER BY seq', [resourceId]);
  let prev = GENESIS;
  for (const [i, r] of rows.entries()) {
    if (r.seq !== i + 1) return { ok: false, brokenAtSeq: i + 1, reason: 'missing row' };
    if (r.prev_hash !== prev) return { ok: false, brokenAtSeq: r.seq, reason: 'chain link does not match' };
    if (r.hash !== digest(r, prev)) return { ok: false, brokenAtSeq: r.seq, reason: 'row content does not match its hash' };
    prev = r.hash;
  }
  return { ok: true, rows: rows.length };
}
