'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText } from '../../lib/api';
import Icon from '../../lib/icons';
import { addDays, fmtMinutes, hhmm, localDate, localMinutes, prettyDate, today, weekStart, zonedInstant, zonedStart } from '../../lib/time';
import { useCrumbs, useShell } from '../shell';

const HOUR = 64;
const STATUS = { held: 'Held', confirmed: 'Confirmed', cancelled: 'Cancelled', completed: 'Completed', no_show: 'No-show', expired: 'Expired' };

export default function Calendar() {
  const { can, user, openDrawer, closeDrawer, drawer, notify } = useShell();
  const [view, setView] = useState('day'), [date, setDate] = useState(() => new URLSearchParams(window.location.search).get('date') ?? today());
  const [resources, setResources] = useState([]), [pick, setPick] = useState(null), [ready, setReady] = useState(false);
  const [bookings, setBookings] = useState({}), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [creating, setCreating] = useState(false), [selected, setSelected] = useState(null);
  const scroller = useRef(null), colRefs = useRef([]), dragRef = useRef(null);
  const [drag, setDrag] = useState(null);

  useCrumbs(['Calendar', view === 'day' ? prettyDate(date) : `Week of ${prettyDate(weekStart(date))}`]);

  useEffect(() => { api('/api/resources').then((r) => { if (r.ok) { setResources(r.data); setPick((p) => p ?? r.data[0]?.id ?? null); } else setError(errorText(r)); setReady(true); }); }, []);

  // Columns: day view = every resource (first 6), week view = seven days of the chosen resource.
  const cols = useMemo(() => {
    if (view === 'day') return resources.slice(0, 6).map((r) => ({ key: r.id, title: r.name, sub: r.tz, res: r, day: date }));
    const r = resources.find((x) => x.id === pick);
    return r ? Array.from({ length: 7 }, (_, i) => { const d = addDays(weekStart(date), i); return { key: d, title: new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric' }), sub: r.tz, res: r, day: d }; }) : [];
  }, [view, resources, pick, date]);

  const load = useCallback(async () => {
    if (!cols.length) { setLoading(false); return; }
    setLoading(true); setError('');
    const lists = view === 'day'
      ? cols.map((c) => ({ id: c.res.id, from: zonedStart(c.day, c.res.tz), to: zonedStart(addDays(c.day, 1), c.res.tz) }))
      : [{ id: cols[0].res.id, from: zonedStart(cols[0].day, cols[0].res.tz), to: zonedStart(addDays(cols[6].day, 1), cols[0].res.tz) }];
    const out = {};
    for (const l of lists) {
      const r = await api(`/api/bookings?resourceId=${l.id}&from=${new Date(l.from).toISOString()}&to=${new Date(l.to).toISOString()}`);
      if (!r.ok) { setError(errorText(r)); break; }
      out[l.id] = r.data;
    }
    setBookings(out); setLoading(false);
  }, [cols, view]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 8 * HOUR - 8; }, [view, loading === false]); // eslint-disable-line react-hooks/exhaustive-deps

  const step = view === 'day' ? 1 : 7;
  const refresh = () => { closeDrawer(); setSelected(null); load(); };
  const show = (b, res) => {
    setSelected(b.id);
    openDrawer({ label: 'Booking details', eyebrow: `Booking · #${b.id}`, body: <BookingDetails booking={b} res={res} can={can} admin={user.role === 'admin'} done={refresh} notify={notify} /> });
  };
  useEffect(() => { if (!drawer) setSelected(null); }, [drawer]);

  // Drag to reschedule: vertical = time (15 min steps), horizontal = day in week view. Day view columns are different
  // resources and a booking cannot change resource, so it only moves in time there. A press that barely moves is a click.
  function startDrag(ev, b, c, ci) {
    if (ev.button !== 0) return;
    const s = Date.parse(b.startsAt), e = Date.parse(b.endsAt);
    dragRef.current = { x: ev.clientX, y: ev.clientY, b, c, ci, startMin: localMinutes(c.res.tz, s), dur: Math.round((e - s) / 60000), moved: false, min: null, to: ci,
      movable: can.write && (b.status === 'held' || b.status === 'confirmed') };
    ev.currentTarget.setPointerCapture(ev.pointerId);
  }
  function moveDrag(ev) {
    const st = dragRef.current;
    if (!st || !st.movable || (!st.moved && Math.hypot(ev.clientX - st.x, ev.clientY - st.y) < 6)) return;
    st.moved = true;
    st.min = Math.max(0, Math.min(1440 - st.dur, Math.round((st.startMin + ((ev.clientY - st.y) / HOUR) * 60) / 15) * 15));
    if (view === 'week') { const i = colRefs.current.findIndex((el) => el && ev.clientX >= el.getBoundingClientRect().left && ev.clientX < el.getBoundingClientRect().right); if (i >= 0) st.to = i; }
    setDrag({ id: st.b.id, min: st.min, from: st.ci, to: st.to, w: colRefs.current[0]?.getBoundingClientRect().width ?? 0 });
  }
  async function endDrag() {
    const st = dragRef.current; dragRef.current = null; setDrag(null);
    if (!st) return;
    if (!st.moved) return show(st.b, st.c.res);
    const day = cols[st.to].day, start = zonedInstant(day, st.min, st.c.res.tz), end = start + st.dur * 60000;
    if (start === Date.parse(st.b.startsAt)) return;
    const r = await api(`/api/bookings/${st.b.id}/reschedule`, { method: 'POST', body: { startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() } });
    if (r.ok) notify(`Moved to ${fmtMinutes(st.min)}`); else notify(errorText(r), true);
    load();
  }
  const cancelDrag = () => { dragRef.current = null; setDrag(null); };
  function keyMove(ev, b, c) { // keyboard route: Alt + Up/Down moves a focused booking by 15 minutes
    if (!ev.altKey || !can.write || !['ArrowUp', 'ArrowDown'].includes(ev.key) || !['held', 'confirmed'].includes(b.status)) return;
    ev.preventDefault();
    const s = Date.parse(b.startsAt) + (ev.key === 'ArrowUp' ? -15 : 15) * 60000;
    api(`/api/bookings/${b.id}/reschedule`, { method: 'POST', body: { startsAt: new Date(s).toISOString(), endsAt: new Date(s + (Date.parse(b.endsAt) - Date.parse(b.startsAt))).toISOString() } })
      .then((r) => { if (r.ok) notify('Moved 15 min ' + (ev.key === 'ArrowUp' ? 'earlier' : 'later')); else notify(errorText(r), true); load(); });
  }
  useEffect(() => { const h = (e) => e.key === 'Escape' && cancelDrag(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, []);

  const gridCols = `64px repeat(${Math.max(cols.length, 1)}, minmax(150px, 1fr))`;
  const nowTz = cols[0]?.res.tz;
  return (
    <section className="panel glass" style={{ paddingBottom: 0 }}>
      <div className="toolbar">
        <button className="iconbtn" onClick={() => setDate(addDays(date, -step))} data-tip="Previous" aria-label="Previous"><Icon name="left" size={20} /></button>
        <button className="iconbtn" onClick={() => setDate(addDays(date, step))} data-tip="Next" aria-label="Next"><Icon name="right" size={20} /></button>
        <button className="pill" onClick={() => setDate(today())}>Today</button>
        <input type="date" name="date" className="input" style={{ width: 170 }} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Go to date" />
        <div className="seg" role="group" aria-label="View">{['day', 'week'].map((v) => <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v === 'day' ? 'Day' : 'Week'}</button>)}</div>
        {view === 'week' && <select className="input" style={{ width: 200 }} value={pick ?? ''} onChange={(e) => setPick(e.target.value)} aria-label="Resource">{resources.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
        <span className="grow" />
        {can.write && <button className="btn primary" onClick={() => setCreating(true)} disabled={!resources.length}>New booking</button>}
      </div>
      {error && <p className="err" role="alert">{error}</p>}
      {ready && !resources.length && <p className="muted">No resources yet. {user.role === 'admin' ? 'Add one under Resources.' : 'Ask an administrator to add one.'}</p>}
      <div className="cal" ref={scroller}>
        <div className="cal-head" style={{ gridTemplateColumns: gridCols }}>
          <div style={{ border: 0 }} />
          {cols.map((c) => <div key={c.key}>{c.title}<small>{c.sub}</small></div>)}
        </div>
        <div className="cal-body" style={{ gridTemplateColumns: gridCols }}>
          <div className="cal-hours">{Array.from({ length: 24 }, (_, h) => <div key={h}>{String(h).padStart(2, '0')}:00</div>)}</div>
          {cols.map((c, ci) => {
            const list = (bookings[c.res.id] ?? []).filter((b) => localDate(c.res.tz, Date.parse(b.startsAt)) === c.day);
            const isToday = nowTz && c.day === localDate(c.res.tz, Date.now());
            return (
              <div className="cal-col" key={c.key} ref={(el) => (colRefs.current[ci] = el)} style={{ height: 24 * HOUR }}>
                {isToday && <div className="now" style={{ top: (localMinutes(c.res.tz, Date.now()) / 60) * HOUR }} data-tip="Now" />}
                {list.map((b) => {
                  const s = Date.parse(b.startsAt), e = Date.parse(b.endsAt), h = Math.max(((e - s) / 3_600_000) * HOUR, 26);
                  const dragging = drag?.id === b.id, movable = can.write && (b.status === 'held' || b.status === 'confirmed');
                  const top = ((dragging ? drag.min : localMinutes(c.res.tz, s)) / 60) * HOUR;
                  const shown = dragging ? `${fmtMinutes(drag.min)}–${fmtMinutes(drag.min + Math.round((e - s) / 60000))}` : `${hhmm(c.res.tz, s)}–${hhmm(c.res.tz, e)}`;
                  const buf = ((Date.parse(b.blockedUntil) - e) / 3_600_000) * HOUR;
                  const tip = b.status === 'held' ? 'Held. It releases by itself if nobody confirms it.' : undefined;
                  return (
                    <div key={b.id}>
                      <button className={`bk ${b.status}${b.kind === 'block' ? ' blockout' : ''}${selected === b.id ? ' sel' : ''}${h < 46 ? ' short' : ''}${movable ? ' movable' : ''}${dragging ? ' dragging' : ''}`}
                        style={{ top, height: h, transform: dragging && drag.w ? `translateX(${(drag.to - drag.from) * drag.w}px)` : undefined }}
                        onPointerDown={(ev) => startDrag(ev, b, c, ci)} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={cancelDrag} onKeyDown={(ev) => keyMove(ev, b, c)}
                        onKeyUp={(ev) => (ev.key === 'Enter' || ev.key === ' ') && show(b, c.res)} data-tip={movable && !dragging ? (tip ? tip + ' Drag to move it.' : 'Drag to reschedule. Alt + arrow keys move it 15 min.') : tip}
                        aria-label={`${b.kind === 'block' ? 'Block-out' : 'Booking'} ${hhmm(c.res.tz, s)} to ${hhmm(c.res.tz, e)}, ${STATUS[b.status]}`}>
                        <b>{b.kind === 'block' ? 'Blocked' : STATUS[b.status]}</b><span className="tnum">{shown}</span>
                      </button>
                      {buf > 1 && b.status !== 'cancelled' && <div className="buf" style={{ top: top + h, height: buf }} data-tip={`${Math.round(buf / HOUR * 60)} min turnaround. Nobody can book this time.`} />}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      {loading && <p className="muted small" style={{ position: 'absolute', bottom: 12, left: 24 }}>Loading…</p>}
      {creating && <NewBooking resources={resources} initial={pick ?? resources[0]?.id} day={date} onClose={() => setCreating(false)} onDone={() => { setCreating(false); load(); notify('Booking saved'); }} />}
    </section>
  );
}

function Slots({ resourceId, durationMinutes, serviceId, date, value, onPick, refreshKey }) {
  const [slots, setSlots] = useState(null), [tz, setTz] = useState('UTC');
  useEffect(() => {
    let live = true; setSlots(null);
    if (!resourceId || !date) return;
    api('/api/resources').then((r) => live && setTz(r.data?.find((x) => x.id === resourceId)?.tz ?? 'UTC'));
    const q = serviceId ? `serviceId=${serviceId}` : `durationMinutes=${durationMinutes}`;
    api(`/api/availability?resourceId=${resourceId}&from=${date}&to=${date}&${q}`).then((r) => live && setSlots(r.ok ? r.data : []));
    return () => { live = false; };
  }, [resourceId, durationMinutes, serviceId, date, refreshKey]);
  if (slots === null) return <p className="muted small">Finding times…</p>;
  if (!slots.length) return <p className="muted">No free times that day. The resource may be closed, or it is fully booked.</p>;
  return <div className="slots" role="listbox" aria-label="Free times">{slots.map((s) => <button type="button" key={s.startsAt} role="option" aria-selected={value?.startsAt === s.startsAt} className={`slot tnum${value?.startsAt === s.startsAt ? ' on' : ''}`} onClick={() => onPick(s)}>{hhmm(tz, Date.parse(s.startsAt))}</button>)}</div>;
}

function NewBooking({ resources, initial, day, onClose, onDone }) {
  const [rid, setRid] = useState(initial), [services, setServices] = useState([]), [svc, setSvc] = useState(''), [mins, setMins] = useState(30);
  const [date, setDate] = useState(day), [slot, setSlot] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [rk, setRk] = useState(0);
  const key = useRef(crypto.randomUUID());
  useEffect(() => { api(`/api/services?resourceId=${rid}`).then((r) => { setServices(r.ok ? r.data : []); setSvc(r.ok && r.data[0] ? r.data[0].id : ''); }); setSlot(null); }, [rid]);
  useEffect(() => { const h = (e) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  async function save(status) {
    setBusy(true); setErr('');
    const r = await api('/api/bookings', { method: 'POST', headers: { 'idempotency-key': key.current }, body: { resourceId: rid, startsAt: slot.startsAt, endsAt: slot.endsAt, status } });
    if (r.ok) return onDone();
    setErr(errorText(r)); setBusy(false);
    if (r.status === 409) { setSlot(null); setRk((x) => x + 1); key.current = crypto.randomUUID(); }
  }
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal glass" role="dialog" aria-modal="true" aria-label="New booking">
        <h2>New booking</h2>
        <div className="field"><label htmlFor="nb-res">Resource</label><select id="nb-res" className="input" value={rid} onChange={(e) => setRid(e.target.value)}>{resources.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.tz}</option>)}</select></div>
        <div className="field"><label htmlFor="nb-svc">Service</label>
          {services.length ? <select id="nb-svc" className="input" value={svc} onChange={(e) => { setSvc(e.target.value); setSlot(null); }}>{services.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.durationMinutes} min</option>)}</select>
            : <input id="nb-svc" type="number" min="5" max="1440" step="5" className="input" value={mins} onChange={(e) => { setMins(Number(e.target.value)); setSlot(null); }} aria-label="Length in minutes" />}
          {!services.length && <span className="muted small">No services on this resource yet, so enter a length in minutes.</span>}</div>
        <div className="field"><label htmlFor="nb-date">Date (resource's local day)</label><input id="nb-date" type="date" className="input" value={date} onChange={(e) => { setDate(e.target.value); setSlot(null); }} /></div>
        <div className="field"><label>Free times</label>
          <Slots resourceId={rid} serviceId={svc || undefined} durationMinutes={mins} date={date} value={slot} onPick={setSlot} refreshKey={rk} /></div>
        {err && <p className="err" role="alert">{err}</p>}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={!slot || busy} onClick={() => save('held')} data-tip="Reserve the time for 10 minutes. It releases by itself unless someone confirms it.">Hold 10 min</button>
          <button className="btn primary" disabled={!slot || busy} onClick={() => save('confirmed')}>Confirm booking</button>
        </div>
      </div>
    </div>
  );
}

function BookingDetails({ booking: b, res, can, admin, done, notify }) {
  const [guest, setGuest] = useState(null), [verify, setVerify] = useState(null), [resched, setResched] = useState(false), [date, setDate] = useState(localDate(res.tz, Date.parse(b.startsAt))), [slot, setSlot] = useState(null), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const s = Date.parse(b.startsAt), e = Date.parse(b.endsAt), mins = Math.round((e - s) / 60000), buffer = Math.round((Date.parse(b.blockedUntil) - e) / 60000);
  const me = Intl.DateTimeFormat().resolvedOptions().timeZone, started = s <= Date.now(), live = b.status === 'held' || b.status === 'confirmed';
  useEffect(() => { if (b.guest && can.write) api(`/api/bookings/${b.id}`).then((r) => r.ok && setGuest(r.data.guestDetails ?? false)); }, [b.id, b.guest, can.write]);
  useEffect(() => { if (admin) api(`/api/resources/${b.resourceId}/audit/verify`).then((r) => setVerify(r.ok ? r.data : null)); }, [admin, b.resourceId]);
  async function act(path, body, ok) {
    setBusy(true); setErr('');
    const r = await api(`/api/bookings/${b.id}/${path}`, { method: 'POST', body });
    if (r.ok) { notify(ok); done(); } else { setErr(errorText(r)); setBusy(false); }
  }
  return (
    <>
      <h2>{b.kind === 'block' ? 'Block-out' : 'Booking'}</h2>
      <div><span className={`chip${b.status === 'held' ? ' held' : ''}${b.status === 'cancelled' ? ' err' : ''}`}><i />{STATUS[b.status]}</span></div>
      <div className="rows">
        <div><span>Resource</span><span>{res.name}</span></div>
        {b.guest && <div><span data-tip="Booked through the public page. Stored encrypted.">Customer</span><span>{guest ? <>{guest.name}<br /><span className="muted small" style={{ fontWeight: 400 }}>{guest.email}</span></> : guest === false ? 'Details pending' : '…'}</span></div>}
        <div><span>{res.tz}</span><span className="tnum">{hhmm(res.tz, s)} – {hhmm(res.tz, e)}</span></div>
        <div><span>Your zone · {me}</span><span className="tnum">{hhmm(me, s)} – {hhmm(me, e)}</span></div>
        <div><span>Length</span><span>{mins} min</span></div>
        <div><span data-tip="Turnaround time after the booking. Nobody can book it.">Cleanup buffer</span><span>+{buffer} min</span></div>
        {admin && <div><span data-tip="Each audit entry is hash-chained to the one before it.">Audit chain</span><span className={verify?.ok ? 'chip ok' : ''}>{verify ? (verify.ok ? '✓ verified' : `broken at #${verify.brokenAtSeq}`) : '…'}</span></div>}
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      {resched && live && (
        <div>
          <div className="field"><label htmlFor="rs-date">New date</label><input id="rs-date" type="date" className="input" value={date} onChange={(e) => { setDate(e.target.value); setSlot(null); }} /></div>
          <Slots resourceId={b.resourceId} durationMinutes={mins} date={date} value={slot} onPick={setSlot} />
          <button className="btn primary block" style={{ marginTop: 14 }} disabled={!slot || busy} onClick={() => act('reschedule', { startsAt: slot.startsAt, endsAt: slot.endsAt }, 'Rescheduled')}>Move booking</button>
        </div>
      )}
      <span style={{ flex: 1 }} />
      {can.write && live && !resched && (
        <>
          {b.status === 'held' && <button className="btn primary block" disabled={busy} onClick={() => act('confirm', undefined, 'Confirmed')}>Confirm</button>}
          {b.status === 'confirmed' && started && <div style={{ display: 'flex', gap: 10 }}><button className="btn block" disabled={busy} onClick={() => act('complete', undefined, 'Marked completed')}>Completed</button><button className="btn block" disabled={busy} onClick={() => act('no-show', undefined, 'Marked no-show')}>No-show</button></div>}
          <button className={`btn block${b.status === 'held' ? '' : ' primary'}`} disabled={busy} onClick={() => setResched(true)}>Reschedule</button>
          <button className="btn block danger" disabled={busy} onClick={() => confirm('Cancel this booking? The time becomes free.') && act('cancel', undefined, 'Cancelled')}>Cancel booking</button>
        </>
      )}
    </>
  );
}
