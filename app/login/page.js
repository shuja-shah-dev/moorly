'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, errorText } from '../lib/api';
import Icon from '../lib/icons';

export default function Login() {
  const router = useRouter();
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('');
    const f = new FormData(e.currentTarget);
    const r = await api('/api/auth/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } });
    if (r.ok) router.replace('/calendar'); else { setError(errorText(r)); setBusy(false); }
  }
  return (
    <main className="center">
      <form className="login glass" onSubmit={submit}>
        <span className="logo"><Icon name="wave" /></span>
        <h1>Sign in</h1>
        <p className="muted" style={{ marginTop: 0, marginBottom: 24 }}>Moorly. A booking engine that cannot double-book.</p>
        <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" className="input" autoComplete="username" required autoFocus /></div>
        <div className="field"><label htmlFor="password">Password</label><input id="password" name="password" type="password" className="input" autoComplete="current-password" required /></div>
        {error && <p className="err" role="alert" style={{ marginTop: 0 }}>{error}</p>}
        <button className="btn primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}
