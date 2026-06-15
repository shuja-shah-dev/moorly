'use client';
import { use, useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorText } from '../../lib/api';
import Icon from '../../lib/icons';
import usePublicTheme from '../../lib/usePublicTheme';
import { addDays, browserTz, hhmm, localDate, today } from '../../lib/time';

const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC'];
const monthLabel = (m) => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const shiftMonth = (m, n) => { const d = new Date(m + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
const long = (tz, iso) => new Date(iso).toLocaleString('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

export default function BookPage({ params }) {
  const { id } = use(params);
  usePublicTheme();
  const [res, setRes] = useState(undefined), [svc, setSvc] = useState(''), [tz, setTz] = useState(() => browserTz());
  const [month, setMonth] = useState(() => today().slice(0, 7)), [all, setAll] = useState([]), [day, setDay] = useState(null), [slot, setSlot] = useState(null);
  const [hold, setHold] = useState(null), [left, setLeft] = useState(0), [done, setDone] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);

  useEffect(() => { api(`/api/public/resources/${id}`).then((r) => { if (r.ok) { setRes(r.data); setSvc(r.data.services[0]?.id ?? ''); } else setRes(null); }); }, [id]);
  const loadSlots = useCallback(async () => {
    if (!res || !svc) return setAll([]);
    const from = addDays(month + '-01', -1), to = addDays(shiftMonth(month, 1) + '-01', 1);
    const r = await api(`/api/public/slots?resourceId=${id}&serviceId=${svc}&from=${from}&to=${to}`);
    setAll(r.ok ? r.data : []);
  }, [res, svc, month, id]);
  useEffect(() => { loadSlots(); }, [loadSlots]);

  // Slots grouped by the customer's own local date.
  const byDay = useMemo(() => { const m = new Map(); for (const s of all) { const d = localDate(tz, Date.parse(s.startsAt)); if (d.startsWith(month)) (m.get(d) ?? m.set(d, []).get(d)).push(s); } return m; }, [all, tz, month]);
  useEffect(() => { if (hold) { const t = setInterval(() => setLeft(Math.max(0, Math.round((Date.parse(hold.holdExpiresAt) - Date.now()) / 1000))), 500); return () => clearInterval(t); } }, [hold]);
  useEffect(() => { if (hold && left === 0 && !done) { setHold(null); setSlot(null); setErr('Your hold ran out. Pick a time again.'); loadSlots(); } }, [left]); // eslint-disable-line react-hooks/exhaustive-deps

  if (res === undefined) return <main className="center"><span className="muted">Loading…</span></main>;
  if (res === null) return <main className="center"><div className="login glass"><h1>Not available</h1><p className="muted">This booking page does not exist or is not open.</p></div></main>;

  const first = new Date(month + '-01T00:00:00Z'), lead = (first.getUTCDay() + 6) % 7, days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const service = res.services.find((s) => s.id === svc);

  async function takeHold() {
    setBusy(true); setErr('');
    const r = await api('/api/public/holds', { method: 'POST', body: { resourceId: id, serviceId: svc, startsAt: slot.startsAt } });
    setBusy(false);
    if (r.ok) { setHold(r.data); setLeft(Math.round((Date.parse(r.data.holdExpiresAt) - Date.now()) / 1000)); }
    else { setErr(errorText(r)); setSlot(null); loadSlots(); }
  }
  async function confirmBooking(e) {
    e.preventDefault(); const f = new FormData(e.currentTarget); setBusy(true); setErr('');
    const r = await api(`/api/public/bookings/${hold.token}/confirm`, { method: 'POST', body: { name: f.get('name'), email: f.get('email') } });
    setBusy(false);
    if (r.ok) setDone(r.data); else { setErr(errorText(r)); if (r.status === 409) { setHold(null); setSlot(null); loadSlots(); } }
  }
  async function release() { await api(`/api/public/bookings/${hold.token}/cancel`, { method: 'POST' }); setHold(null); setSlot(null); loadSlots(); }

  return (
    <main className="center">
      <div className="pub glass">
        <section>
          <div className="brand" style={{ padding: 0, fontSize: 28 }}><span className="logo"><Icon name="wave" /></span><span>{res.name}</span></div>
          <h1 className="serif" style={{ fontSize: 56, lineHeight: 1, margin: '26px 0 8px' }}>{service?.name ?? 'Book a time'}</h1>
          {service && <p className="muted tnum" style={{ marginTop: 0 }}>{service.durationMinutes} min</p>}
          {res.services.length > 1 && <div className="field"><label htmlFor="svc">Service</label><select id="svc" className="input" value={svc} onChange={(e) => { setSvc(e.target.value); setSlot(null); setDay(null); }}>{res.services.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.durationMinutes} min</option>)}</select></div>}
          <div className="field"><label htmlFor="tz">Your timezone</label><select id="tz" className="input" value={tz} onChange={(e) => { setTz(e.target.value); setSlot(null); setDay(null); }}>{(zones.includes(tz) ? zones : [tz, ...zones]).map((z) => <option key={z}>{z}</option>)}</select></div>
          <p className="muted small">Shop timezone: {res.tz}</p>
        </section>

        {!res.services.length ? <section style={{ gridColumn: 'span 2' }}><p className="muted">Nothing can be booked here yet.</p></section> : done ? <Done done={done} tz={tz} token={hold.token} /> : hold ? (
          <section style={{ gridColumn: 'span 2' }}>
            <h2 className="serif" style={{ fontSize: 40, marginBottom: 6 }}>Your details</h2>
            <p className="muted" style={{ marginTop: 0 }}>{long(tz, hold.startsAt)} <span className="small">({tz})</span></p>
            <p><span className="chip held" data-tip="The time is reserved for you. It is released automatically if you do not confirm."><i />Held for {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span></p>
            <form onSubmit={confirmBooking} style={{ maxWidth: 420 }}>
              <div className="field"><label htmlFor="g-name">Name</label><input id="g-name" name="name" className="input" required maxLength={100} autoComplete="name" autoFocus /></div>
              <div className="field"><label htmlFor="g-email">Email</label><input id="g-email" name="email" type="email" className="input" required autoComplete="email" /></div>
              {err && <p className="err" role="alert">{err}</p>}
              <div style={{ display: 'flex', gap: 10 }}><button type="button" className="btn" onClick={release}>Release the time</button><button className="btn primary" style={{ flex: 1 }} disabled={busy}>Confirm booking</button></div>
              <p className="muted small">Your name and email are stored encrypted and only the shop sees them.</p>
            </form>
          </section>
        ) : (
          <>
            <section>
              <div className="toolbar" style={{ marginBottom: 14 }}>
                <h2 className="serif" style={{ fontSize: 38 }}>{monthLabel(month)}</h2><span className="grow" />
                <button className="iconbtn" onClick={() => setMonth(shiftMonth(month, -1))} disabled={month <= today(tz).slice(0, 7)} data-tip="Previous month" aria-label="Previous month"><Icon name="left" size={20} /></button>
                <button className="iconbtn" onClick={() => setMonth(shiftMonth(month, 1))} data-tip="Next month" aria-label="Next month"><Icon name="right" size={20} /></button>
              </div>
              <div className="month" role="grid" aria-label={monthLabel(month)}>
                {['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].map((d) => <div key={d} className="dow">{d}</div>)}
                {Array.from({ length: lead }, (_, i) => <span key={'b' + i} />)}
                {Array.from({ length: days }, (_, i) => { const d = `${month}-${String(i + 1).padStart(2, '0')}`, has = byDay.has(d); return <button key={d} className={`day${day === d ? ' on' : ''}`} disabled={!has} aria-pressed={day === d} onClick={() => { setDay(d); setSlot(null); setErr(''); }} aria-label={`${d}${has ? '' : ', no times'}`}>{i + 1}</button>; })}
              </div>
              {!all.length && <p className="muted small" style={{ marginTop: 14 }}>No free times this month.</p>}
            </section>
            <section>
              {day ? (
                <>
                  <h3>{new Date(day + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}</h3>
                  <p className="muted small" style={{ marginTop: 0 }}>Times in {tz}</p>
                  <div className="slotcol" role="listbox" aria-label="Free times">{byDay.get(day).map((s) => <button key={s.startsAt} role="option" aria-selected={slot?.startsAt === s.startsAt} className={`slot tnum${slot?.startsAt === s.startsAt ? ' on' : ''}`} onClick={() => setSlot(s)}>{hhmm(tz, Date.parse(s.startsAt))}</button>)}</div>
                  {err && <p className="err" role="alert">{err}</p>}
                  <button className="btn primary block" style={{ marginTop: 14 }} disabled={!slot || busy} onClick={takeHold}>Hold slot for 10 min</button>
                </>
              ) : <p className="muted">{err ? <span className="err">{err}</span> : 'Pick a day to see free times.'}</p>}
            </section>
          </>
        )}
      </div>
    </main>
  );
}

function Done({ done, tz, token }) {
  const link = typeof window === 'undefined' ? '' : `${window.location.origin}/b/${token}`;
  return (
    <section style={{ gridColumn: 'span 2' }}>
      <h2 className="serif" style={{ fontSize: 48, marginBottom: 6 }}>You are booked</h2>
      <p style={{ fontSize: 18, marginTop: 0 }}>{done.service ? `${done.service} · ` : ''}{long(tz, done.startsAt)} <span className="muted small">({tz})</span></p>
      <p className="muted">Keep this link. It is the only way to see or cancel your booking, because there is no account.</p>
      <div className="field"><label htmlFor="link">Your booking link</label><input id="link" className="input" readOnly value={link} onFocus={(e) => e.target.select()} /></div>
      <a className="btn" href={`/b/${token}`}>Open booking</a>
    </section>
  );
}
