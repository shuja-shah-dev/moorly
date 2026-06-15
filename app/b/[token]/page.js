'use client';
import { use, useEffect, useState } from 'react';
import { api, errorText } from '../../lib/api';
import Icon from '../../lib/icons';
import usePublicTheme from '../../lib/usePublicTheme';
import { browserTz } from '../../lib/time';

const STATUS = { held: 'Held, not yet confirmed', confirmed: 'Confirmed', cancelled: 'Cancelled', expired: 'Expired', completed: 'Completed', no_show: 'Missed' };

export default function GuestBooking({ params }) {
  const { token } = use(params);
  usePublicTheme();
  const [b, setB] = useState(undefined), [err, setErr] = useState(''), [busy, setBusy] = useState(false), tz = browserTz();
  useEffect(() => { api(`/api/public/bookings/${token}`).then((r) => setB(r.ok ? r.data : null)); }, [token]);
  if (b === undefined) return <main className="center"><span className="muted">Loading…</span></main>;
  if (b === null) return <main className="center"><div className="login glass"><h1>Not found</h1><p className="muted">This link is not valid.</p></div></main>;
  const when = (zone) => new Date(b.startsAt).toLocaleString('en-GB', { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const live = (b.status === 'confirmed' || b.status === 'held') && Date.parse(b.startsAt) > Date.now();
  async function cancel() {
    if (!confirm('Cancel this booking? The time becomes free for others.')) return;
    setBusy(true); const r = await api(`/api/public/bookings/${token}/cancel`, { method: 'POST' }); setBusy(false);
    if (r.ok) setB(r.data); else setErr(errorText(r));
  }
  return (
    <main className="center">
      <div className="login glass" style={{ width: 'min(520px,100%)' }}>
        <div className="brand" style={{ padding: 0, fontSize: 26 }}><span className="logo"><Icon name="wave" /></span><span>{b.resource.name}</span></div>
        <h1 className="serif" style={{ fontSize: 48, lineHeight: 1, margin: '22px 0 12px' }}>{b.service ?? 'Your booking'}</h1>
        <p><span className={`chip${b.status === 'cancelled' || b.status === 'expired' ? ' err' : ' ok'}`}><i />{STATUS[b.status] ?? b.status}</span></p>
        <div className="rows">
          <div><span>When</span><span>{when(tz)}</span></div>
          <div><span>Your timezone</span><span>{tz}</span></div>
          <div><span>At the shop ({b.resource.tz})</span><span>{when(b.resource.tz)}</span></div>
        </div>
        {err && <p className="err" role="alert">{err}</p>}
        {live && <button className="btn block danger" style={{ marginTop: 18 }} onClick={cancel} disabled={busy}>Cancel booking</button>}
      </div>
    </main>
  );
}
