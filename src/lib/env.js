// Validated at boot (instrumentation.js) and on first use. Fails closed on a missing or weak secret.
export function env() {
  const e = process.env;
  const bad = [];
  if (!e.DATABASE_URL) bad.push('DATABASE_URL');
  if (!e.AUDIT_HMAC_KEY || e.AUDIT_HMAC_KEY.length < 32 || /change-me/i.test(e.AUDIT_HMAC_KEY)) bad.push('AUDIT_HMAC_KEY (at least 32 characters, not the placeholder)');
  if (bad.length) throw new Error(`invalid environment: ${bad.join(', ')}`);
  return { databaseUrl: e.DATABASE_URL, auditKey: e.AUDIT_HMAC_KEY, poolMax: Number(e.DB_POOL_MAX ?? 10) };
}
