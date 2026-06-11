'use client';
import { useEffect, useState } from 'react';
import { api, errorText } from '../../lib/api';
import { useCrumbs, useShell } from '../shell';

export default function Audit() {
  useCrumbs(['Audit log']);
  const { user } = useShell();
  const [resources, setResources] = useState([]), [rid, setRid] = useState(''), [verify, setVerify] = useState(null), [rows, setRows] = useState(null), [error, setError] = useState('');
  useEffect(() => { if (user.role === 'admin') api('/api/resources').then((r) => { if (r.ok) { setResources(r.data); setRid('system'); } }); }, [user.role]);
  useEffect(() => {
    if (!rid) return; setVerify(null); setRows(null); setError('');
    api(`/api/resources/${rid}/audit/verify`).then((r) => setVerify(r.ok ? r.data : null));
    api(`/api/resources/${rid}/audit?limit=100`).then((r) => (r.ok ? setRows(r.data) : setError(errorText(r))));
  }, [rid]);
  if (user.role !== 'admin') return <section className="panel glass"><h2 className="serif" style={{ fontSize: 40 }}>Audit log</h2><p className="muted">Only administrators can read the audit log.</p></section>;
  return (
    <section className="panel glass scroll">
      <div className="toolbar">
        <h2 className="serif" style={{ fontSize: 40 }}>Audit log</h2><span className="grow" />
        <select className="input" style={{ width: 240 }} value={rid} onChange={(e) => setRid(e.target.value)} aria-label="Resource"><option value="system">System: users and sign-ins</option>{resources.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
        {verify && <span className={`chip ${verify.ok ? 'ok' : 'err'}`} data-tip="Each entry is hash-chained to the one before it. Verification recomputes every link and names the first row that does not match."><i />{verify.ok ? `Chain verified · ${verify.rows} entries` : `Broken at entry #${verify.brokenAtSeq}: ${verify.reason}`}</span>}
      </div>
      {error && <p className="err" role="alert">{error}</p>}
      {rows && !rows.length && <p className="muted">No entries yet for this resource.</p>}
      {rows?.length > 0 && (
        <table><thead><tr><th>#</th><th>When</th><th>Action</th><th>Entity</th><th>By</th><th>Hash</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.seq} style={verify && !verify.ok && r.seq === verify.brokenAtSeq ? { background: 'color-mix(in srgb,var(--err) 18%,transparent)' } : undefined}>
            <td className="tnum">{r.seq}</td><td className="tnum">{new Date(r.at).toLocaleString('en-GB')}</td><td>{r.action}</td><td>{r.entity} #{r.entityId}</td><td>{r.actorId ? `user ${r.actorId}` : 'system'}</td><td className="hash">{r.hash}</td></tr>)}</tbody></table>
      )}
    </section>
  );
}
