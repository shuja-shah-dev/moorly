import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from './env.js';

// AES-256-GCM for personal data at rest. The stored text is v1:<key id>:<iv>:<tag>:<ciphertext>.
// `aad` (for example "booking:42:name") is authenticated, so a value copied to another row or field fails to decrypt.
// ponytail: one active key; rotation means decrypting with the key named in the blob. Add a key ring when a second key exists.
export function encryptField(plain, aad) {
  const { fieldKey, fieldKeyId } = env();
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', fieldKey, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', fieldKeyId, iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join(':');
}

export function decryptField(blob, aad) {
  const [v, kid, iv, tag, ct] = String(blob).split(':');
  const { fieldKey, fieldKeyId } = env();
  if (v !== 'v1' || kid !== fieldKeyId) throw new Error('unknown field key');
  const d = createDecipheriv('aes-256-gcm', fieldKey, Buffer.from(iv, 'base64url'));
  d.setAAD(Buffer.from(aad)); d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}
