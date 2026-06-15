'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../../lib/api';
import { useCrumbs, useShell } from '../shell';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC'];

export default function Resources() {
  useCrumbs(['Resources']);
  const { can, openDrawer, closeDrawer, notify } = useShell();
  const [list, setList] = useState(null), [error, setError] = useState('');
  const load = useCallback(() => api('/api/resources').then((r) => (r.ok ? setList(r.data) : setError(errorText(r)))), []);
  useEffect(() => { load(); }, [load]);
  const open = (r) => openDrawer({ label: 'Resource', eyebrow: 'Resource', body: <ResourceEditor key={r.id} res={r} admin={can.admin} notify={notify} /> });
  const create = () => openDrawer({ label: 'New resource', eyebrow: 'New resource', body: <NewResource done={(r) => { load(); notify('Resource created'); open(r); }} /> });
  return (
    <section className="panel glass scroll">
      <div className="toolbar"><h2 className="serif" style={{ fontSize: 40 }}>Resources</h2><span className="grow" />{can.admin && <button className="btn primary" onClick={create}>New resource</button>}</div>
      {error && <p className="err" role="alert">{error}</p>}
      {list && !list.length && <p className="muted">Nothing here yet. A resource is anything a customer books: a chair, a room, a person, a unit.</p>}
      <div className="cards">{(list ?? []).map((r) => (
        <button key={r.id} className="card glass" onClick={() => open(r)}><h3>{r.name}</h3><div className="muted">{r.tz}</div><div className="muted small">Turnaround buffer {r.bufferMinutes} min</div></button>
      ))}</div>
    </section>
  );
}

function NewResource({ done }) {
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setErr('');
    const f = new FormData(e.currentTarget);
    const r = await api('/api/resources', { method: 'POST', body: { name: f.get('name'), tz: f.get('tz'), bufferMinutes: Number(f.get('buffer')) } });
    if (r.ok) done(r.data); else { setErr(errorText(r)); setBusy(false); }
  }
  return (
    <form onSubmit={submit}>
      <h2 className="serif" style={{ fontSize: 40, marginBottom: 16 }}>New resource</h2>
      <div className="field"><label htmlFor="r-name">Name</label><input id="r-name" name="name" className="input" required maxLength={80} placeholder="Chair 1" /></div>
      <div className="field"><label htmlFor="r-tz">Timezone</label><select id="r-tz" name="tz" className="input" defaultValue="Europe/London">{zones.map((z) => <option key={z}>{z}</option>)}</select></div>
      <div className="field"><label htmlFor="r-buf">Turnaround buffer (minutes)</label><input id="r-buf" name="buffer" type="number" min="0" max="240" defaultValue="0" className="input" /></div>
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn primary block" disabled={busy}>Create resource</button>
    </form>
  );
}

function ResourceEditor({ res, admin, notify }) {
  const [pub, setPub] = useState(!!res.publicBooking), [week, setWeek] = useState(null), [exceptions, setExceptions] = useState([]), [services, setServices] = useState([]), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const loadAll = useCallback(async () => {
    const [a, s] = await Promise.all([api(`/api/resources/${res.id}/availability`), api(`/api/services?resourceId=${res.id}`)]);
    if (a.ok) {
      setWeek(DAYS.map((_, i) => { const r = a.data.rules.find((x) => x.weekday === i + 1); return { on: !!r, start: r?.start ?? '09:00', end: r?.end ?? '17:00' }; }));
      setExceptions(a.data.exceptions);
    }
    if (s.ok) setServices(s.data);
  }, [res.id]);
  useEffect(() => { loadAll(); }, [loadAll]);
  const set = (i, patch) => setWeek(week.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  async function save() {
    setBusy(true); setErr('');
    // One window per weekday here; a day with several windows set through the API is shown as its first window and would be replaced.
    const rules = week.flatMap((d, i) => (d.on ? [{ weekday: i + 1, start: d.start, end: d.end }] : []));
    const r = await api(`/api/resources/${res.id}/availability`, { method: 'PUT', body: { rules, exceptions } });
    setBusy(false); if (r.ok) notify('Opening hours saved'); else setErr(errorText(r));
  }
  async function addService(e) {
    e.preventDefault(); const form = e.currentTarget, f = new FormData(form); // currentTarget is gone after the await
    setErr('');
    const r = await api(`/api/resources/${res.id}/services`, { method: 'POST', body: { name: f.get('name'), durationMinutes: Number(f.get('mins')) } });
    if (r.ok) { form.reset(); loadAll(); notify('Service added'); } else setErr(errorText(r));
  }
  const addClosed = (e) => { e.preventDefault(); const d = new FormData(e.currentTarget).get('date'); if (d && !exceptions.some((x) => x.date === d)) setExceptions([...exceptions, { date: d, closed: true }].sort((a, b) => (a.date < b.date ? -1 : 1))); e.currentTarget.reset(); };
  return (
    <>
      <h2 className="serif" style={{ fontSize: 40 }}>{res.name}</h2>
      <div className="muted">{res.tz} · buffer {res.bufferMinutes} min</div>
      <h3 style={{ marginTop: 10 }}>Public booking page</h3>
      <label style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input type="checkbox" checked={pub} disabled={!admin} onChange={async (e) => {
          const on = e.target.checked, r = await api(`/api/resources/${res.id}`, { method: 'PATCH', body: { publicBooking: on } });
          if (r.ok) { setPub(on); res.publicBooking = on; notify(on ? 'Public booking is on' : 'Public booking is off'); } else setErr(errorText(r));
        }} />
        Let customers book this resource online
      </label>
      {pub && <input className="input" readOnly aria-label="Public booking link" value={`${typeof window === 'undefined' ? '' : window.location.origin}/book/${res.id}`} onFocus={(e) => e.target.select()} />}
      {pub && !services.length && <p className="muted small">Add at least one service below, or the page has nothing to offer.</p>}
      <h3 style={{ marginTop: 10 }}>Opening hours <span className="muted small">(local time)</span></h3>
      {!week ? <p className="muted">Loading…</p> : (
        <div className="hours">{DAYS.map((d, i) => (
          <div key={d} style={{ display: 'contents' }}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={week[i].on} disabled={!admin} onChange={(e) => set(i, { on: e.target.checked })} />{d.slice(0, 3)}</label>
            <input type="time" className="input" aria-label={`${d} opens`} value={week[i].start} disabled={!admin || !week[i].on} onChange={(e) => set(i, { start: e.target.value })} />
            <input type="time" className="input" aria-label={`${d} closes`} value={week[i].end} disabled={!admin || !week[i].on} onChange={(e) => set(i, { end: e.target.value })} />
          </div>))}</div>
      )}
      <h3 style={{ marginTop: 10 }}>Closed days</h3>
      <div>{exceptions.map((x) => <span key={x.date + (x.start ?? '')} className="chip" style={{ margin: '0 6px 6px 0' }}>{x.closed ? `${x.date} closed` : `${x.date} ${x.start}–${x.end}`}{admin && <button aria-label={`Remove ${x.date}`} style={{ border: 0, background: 'none' }} onClick={() => setExceptions(exceptions.filter((y) => y !== x))}>×</button>}</span>)}</div>
      {admin && <form onSubmit={addClosed} style={{ display: 'flex', gap: 8 }}><input type="date" name="date" className="input" aria-label="Closed date" required /><button className="btn">Add</button></form>}
      {admin && <button className="btn primary block" onClick={save} disabled={busy || !week}>Save opening hours</button>}
      <h3 style={{ marginTop: 10 }}>Services</h3>
      {services.map((s) => <div key={s.id} className="rows"><div><span>{s.name}</span><span>{s.durationMinutes} min</span></div></div>)}
      {!services.length && <p className="muted small">No services yet.</p>}
      {admin && <form onSubmit={addService} style={{ display: 'flex', gap: 8 }}><input name="name" className="input" placeholder="Service name" required aria-label="Service name" /><input name="mins" type="number" min="5" max="1440" step="5" defaultValue="30" className="input" style={{ width: 90 }} aria-label="Minutes" /><button className="btn">Add</button></form>}
      {err && <p className="err" role="alert">{err}</p>}
    </>
  );
}
