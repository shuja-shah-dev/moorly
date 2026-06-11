'use client';
import { useState } from 'react';
import { api, errorText } from '../../lib/api';
import { useCrumbs, useShell } from '../shell';
import { browserTz } from '../../lib/time';

export default function Settings() {
  useCrumbs(['Settings']);
  const { user, notify } = useShell();
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  async function change(e) {
    e.preventDefault(); const form = e.currentTarget, f = new FormData(form); setErr('');
    if (f.get('next') !== f.get('again')) return setErr('The two new passwords differ.');
    setBusy(true);
    const r = await api('/api/auth/password', { method: 'POST', body: { current: f.get('current'), next: f.get('next') } });
    setBusy(false);
    if (r.ok) { form.reset(); notify('Password changed. Your other sessions ended.'); } else setErr(errorText(r));
  }
  return (
    <section className="panel glass scroll">
      <h2 className="serif" style={{ fontSize: 40, marginBottom: 18 }}>Settings</h2>
      <div className="rows" style={{ maxWidth: 520 }}>
        <div><span>Signed in as</span><span>{user.email}</span></div>
        <div><span>Role</span><span>{user.role}</span></div>
        <div><span>Your timezone</span><span>{browserTz()}</span></div>
      </div>
      <form onSubmit={change} style={{ maxWidth: 520, marginTop: 28 }}>
        <h3 style={{ marginBottom: 12 }}>Change password</h3>
        <div className="field"><label htmlFor="pw-cur">Current password</label><input id="pw-cur" name="current" type="password" className="input" autoComplete="current-password" required /></div>
        <div className="field"><label htmlFor="pw-new">New password (12+ characters)</label><input id="pw-new" name="next" type="password" className="input" autoComplete="new-password" minLength={12} required /></div>
        <div className="field"><label htmlFor="pw-again">New password again</label><input id="pw-again" name="again" type="password" className="input" autoComplete="new-password" minLength={12} required /></div>
        {err && <p className="err" role="alert">{err}</p>}
        <button className="btn primary" disabled={busy}>Change password</button>
      </form>
      <p className="muted small" style={{ maxWidth: 520, marginTop: 20 }}>Switch the theme with the sun or moon button in the top bar.</p>
    </section>
  );
}
