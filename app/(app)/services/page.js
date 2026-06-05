'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, errorText } from '../../lib/api';
import { useCrumbs } from '../shell';

export default function Services() {
  useCrumbs(['Services']);
  const [rows, setRows] = useState(null), [error, setError] = useState('');
  useEffect(() => {
    (async () => {
      const r = await api('/api/resources');
      if (!r.ok) return setError(errorText(r));
      const all = await Promise.all(r.data.map(async (res) => ({ res, services: (await api(`/api/services?resourceId=${res.id}`)).data ?? [] })));
      setRows(all);
    })();
  }, []);
  return (
    <section className="panel glass scroll">
      <div className="toolbar"><h2 className="serif" style={{ fontSize: 40 }}>Services</h2><span className="grow" /><Link href="/resources" className="btn">Add services on a resource</Link></div>
      {error && <p className="err" role="alert">{error}</p>}
      {rows && !rows.some((x) => x.services.length) && <p className="muted">No services yet. A service is a length of time (a 30 minute trim) offered by a resource.</p>}
      {rows?.some((x) => x.services.length) && (
        <table><thead><tr><th>Service</th><th>Resource</th><th>Length</th></tr></thead>
          <tbody>{rows.flatMap(({ res, services }) => services.map((s) => <tr key={s.id}><td>{s.name}</td><td>{res.name} <span className="muted small">{res.tz}</span></td><td className="tnum">{s.durationMinutes} min</td></tr>))}</tbody></table>
      )}
    </section>
  );
}
