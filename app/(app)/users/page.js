'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../../lib/api';
import { useCrumbs, useShell } from '../shell';

const ROLES = [['admin', 'Admin: everything, including users'], ['staff', 'Staff: bookings and calendar'], ['viewer', 'Viewer: read only']];
const generate = () => { const a = new Uint8Array(15); crypto.getRandomValues(a); return Array.from(a, (x) => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join('').replace(/(.{5})/g, '$1-').slice(0, -1); };

export default function Users() {
  useCrumbs(['Users']);
  const { user, openDrawer, closeDrawer, notify } = useShell();
  const [rows, setRows] = useState(null), [error, setError] = useState('');
  const load = useCallback(() => api('/api/users').then((r) => (r.ok ? setRows(r.data) : setError(errorText(r)))), []);
  useEffect(() => { if (user.role === 'admin') load(); }, [load, user.role]);
  if (user.role !== 'admin') return <section className="panel glass"><h2 className="serif" style={{ fontSize: 40 }}>Users</h2><p className="muted">Only administrators manage users.</p></section>;
  const edit = (u) => openDrawer({ label: 'User', eyebrow: 'User', body: <Edit key={u.id} u={u} self={u.id === user.id} done={() => { load(); }} notify={notify} /> });
  const create = () => openDrawer({ label: 'New user', eyebrow: 'New user', body: <Create done={(u) => { load(); closeDrawer(); notify(`Created ${u.email}`); }} /> });
  return (
    <section className="panel glass scroll">
      <div className="toolbar"><h2 className="serif" style={{ fontSize: 40 }}>Users</h2><span className="grow" /><button className="btn primary" onClick={create}>New user</button></div>
      {error && <p className="err" role="alert">{error}</p>}
      {rows && (
        <table><thead><tr><th>Email</th><th>Role</th><th>Status</th><th>Created</th></tr></thead>
          <tbody>{rows.map((u) => (
            <tr key={u.id} onClick={() => edit(u)} style={{ cursor: 'pointer' }} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && edit(u)}>
              <td>{u.email}{u.id === user.id && <span className="muted small"> (you)</span>}</td><td><span className="chip">{u.role}</span></td>
              <td>{u.disabled ? <span className="chip err"><i />Disabled</span> : u.locked ? <span className="chip err" data-tip="Locked after too many wrong passwords. It clears by itself, or reset the password."><i />Locked</span> : <span className="chip ok"><i />Active</span>}</td>
              <td className="tnum">{new Date(u.createdAt).toLocaleDateString('en-GB')}</td></tr>))}</tbody></table>
      )}
    </section>
  );
}

function PasswordField({ id, value, onChange }) {
  return (
    <div className="field"><label htmlFor={id}>Password (12+ characters)</label>
      <div style={{ display: 'flex', gap: 8 }}>
        <input id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" minLength={12} required />
        <button type="button" className="btn" onClick={() => onChange(generate())} data-tip="Make a random password. Share it once; it is not shown again.">Generate</button>
      </div>
    </div>
  );
}

function Create({ done }) {
  const [email, setEmail] = useState(''), [role, setRole] = useState('staff'), [pw, setPw] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setErr('');
    const r = await api('/api/users', { method: 'POST', body: { email, role, password: pw } });
    if (r.ok) done(r.data); else { setErr(errorText(r)); setBusy(false); }
  }
  return (
    <form onSubmit={submit}>
      <h2 className="serif" style={{ fontSize: 40, marginBottom: 16 }}>New user</h2>
      <div className="field"><label htmlFor="u-email">Email</label><input id="u-email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} required /></div>
      <div className="field"><label htmlFor="u-role">Role</label><select id="u-role" className="input" value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
      <PasswordField id="u-pw" value={pw} onChange={setPw} />
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn primary block" disabled={busy}>Create user</button>
    </form>
  );
}

function Edit({ u: first, self, done, notify }) {
  const [u, setU] = useState(first), [role, setRole] = useState(first.role), [pw, setPw] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [shown, setShown] = useState('');
  async function patch(body, ok) {
    setBusy(true); setErr('');
    const r = await api(`/api/users/${u.id}`, { method: 'PATCH', body });
    setBusy(false);
    if (r.ok) { setU(r.data); setRole(r.data.role); notify(ok); done(); return r.data; } setErr(errorText(r));
  }
  return (
    <>
      <h2 className="serif" style={{ fontSize: 34, wordBreak: 'break-all' }}>{u.email}</h2>
      <div><span className={`chip${u.disabled ? ' err' : ' ok'}`}><i />{u.disabled ? 'Disabled' : 'Active'}</span></div>
      {self && <p className="muted small">This is you. Change your own password under Settings. Your role and status are changed by another admin.</p>}
      <div className="field"><label htmlFor="e-role">Role</label>
        <select id="e-role" className="input" value={role} disabled={self || busy} onChange={(e) => setRole(e.target.value)}>{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
      {!self && role !== u.role && <button className="btn primary block" disabled={busy} onClick={() => patch({ role }, 'Role changed')}>Save role</button>}
      {!self && (
        <>
          <PasswordField id="e-pw" value={pw} onChange={setPw} />
          <button className="btn block" disabled={busy || pw.length < 12} onClick={async () => { if (await patch({ password: pw }, 'Password reset. Their sessions ended.')) { setShown(pw); setPw(''); } }}>Reset password</button>
          {shown && <p className="small">New password, shown once: <b className="tnum" style={{ userSelect: 'all' }}>{shown}</b></p>}
          <span style={{ flex: 1 }} />
          <button className={`btn block${u.disabled ? '' : ' danger'}`} disabled={busy} onClick={() => patch({ disabled: !u.disabled }, u.disabled ? 'User enabled' : 'User disabled. Their sessions ended.')}>{u.disabled ? 'Enable user' : 'Disable user'}</button>
        </>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </>
  );
}
