// Same-origin fetch; the session lives in an HttpOnly cookie, so no token is handled here.
export async function api(path, { method = 'GET', body, headers } = {}) {
  const res = await fetch(path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}
export const errorText = (r) => ({
  slot_taken: 'That time was just taken. Pick another slot.', bad_state: 'That booking can no longer be changed this way.',
  forbidden: 'Your role cannot do this.', unauthenticated: 'Please sign in again.', locked: 'Account locked for a while after too many attempts.',
  bad_credentials: 'Email or password is wrong.', rate_limited: 'Too many attempts. Wait a minute.',
}[r.data?.error] ?? r.data?.message ?? 'Something went wrong.');
