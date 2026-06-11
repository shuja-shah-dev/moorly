'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { api } from '../lib/api';
import Icon from '../lib/icons';
import { browserTz } from '../lib/time';

const Ctx = createContext(null);
export const useShell = () => useContext(Ctx);

// Pages call useCrumbs([...]) to fill the breadcrumb bar (it replaces page titles) and useDrawer() for the right drawer.
export function useCrumbs(list) {
  const { setCrumbs } = useShell();
  const key = list.join('|');
  useEffect(() => { setCrumbs(list); return () => setCrumbs([]); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

const NAV = [
  { group: 'Operate', items: [['/calendar', 'Calendar', 'calendar'], ['/resources', 'Resources', 'grid'], ['/services', 'Services', 'tag']] },
  { group: 'Manage', admin: true, items: [['/users', 'Users', 'users'], ['/audit', 'Audit log', 'shield']] },
];

export default function Shell({ children }) {
  const router = useRouter(), path = usePathname();
  const [user, setUser] = useState(null), [crumbs, setCrumbs] = useState([]), [drawer, setDrawer] = useState(null);
  const [collapsed, setCollapsed] = useState(false), [width, setWidth] = useState(270), [menu, setMenu] = useState(false), [light, setLight] = useState(false);
  const [toast, setToast] = useState(null);
  const menuRef = useRef(null);

  useEffect(() => {
    api('/api/auth/me').then((r) => (r.ok ? setUser(r.data) : router.replace('/login')));
    const s = JSON.parse(localStorage.getItem('moorly.ui') ?? '{}');
    if (s.collapsed != null) setCollapsed(s.collapsed);
    if (s.width) setWidth(s.width);
    if (s.light) setLight(true);
  }, [router]);
  useEffect(() => { localStorage.setItem('moorly.ui', JSON.stringify({ collapsed, width, light })); document.body.classList.toggle('light', light); }, [collapsed, width, light]);
  useEffect(() => { const h = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenu(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);

  const notify = useCallback((text, bad) => { setToast({ text, bad }); setTimeout(() => setToast(null), 3200); }, []);
  const startResize = (e) => {
    e.preventDefault();
    const move = (ev) => setWidth(Math.min(380, Math.max(220, ev.clientX - 16)));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const signOut = async () => { await api('/api/auth/logout', { method: 'POST' }); router.replace('/login'); };

  if (!user) return <div className="center"><span className="muted">Loading…</span></div>;
  const can = { write: user.role === 'admin' || user.role === 'staff', admin: user.role === 'admin' };
  const initials = user.email.slice(0, 2).toUpperCase();
  const name = user.email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

  return (
    <Ctx.Provider value={{ user, can, setCrumbs, drawer, openDrawer: setDrawer, closeDrawer: () => setDrawer(null), notify }}>
      <div className="shell">
        <aside className={`sidebar glass${collapsed ? ' collapsed' : ''}`} style={{ width: collapsed ? 84 : width }} aria-label="Main">
          <div className="brand"><span className="logo"><Icon name="wave" /></span><span className="label">Moorly</span></div>
          {NAV.filter((g) => !g.admin || user.role === 'admin').map((g) => (
            <div key={g.group}>
              <div className="group">{g.group}</div>
              {g.items.map(([href, label, icon]) => (
                <Link key={href} href={href} className={`nav${path.startsWith(href) ? ' on' : ''}`} data-tip={collapsed ? label : undefined} aria-label={label}>
                  <Icon name={icon} /><span className="label">{label}</span>
                </Link>
              ))}
            </div>
          ))}
          <div className="spacer" />
          <Link href="/settings" className={`nav${path.startsWith('/settings') ? ' on' : ''}`} data-tip={collapsed ? 'Settings' : undefined} aria-label="Settings"><Icon name="gear" /><span className="label">Settings</span></Link>
          <button className="nav" onClick={() => setCollapsed(!collapsed)} data-tip={collapsed ? 'Expand sidebar' : undefined} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
            <Icon name="panel" /><span className="label">Collapse sidebar</span>
          </button>
          {!collapsed && <div className="resize" onPointerDown={startResize} role="separator" aria-orientation="vertical" aria-label="Resize sidebar" />}
        </aside>
        <div className="main">
          <header className="topbar glass">
            <button className="iconbtn" onClick={() => setCollapsed(!collapsed)} data-tip="Toggle sidebar" aria-label="Toggle sidebar"><Icon name="panel" size={20} /></button>
            <nav className="crumbs" aria-label="Breadcrumb"><span>Moorly</span>{crumbs.map((c, i) => <span key={i} style={{ display: 'contents' }}><i>/</i>{i === crumbs.length - 1 ? <b>{c}</b> : <span>{c}</span>}</span>)}</nav>
            <span style={{ flex: 1 }} />
            <span className="pill" data-tip="Times on this page use each resource's own timezone; this is yours">{browserTz()}</span>
            <button className="iconbtn" onClick={() => setLight(!light)} data-tip={light ? 'Switch to dark theme' : 'Switch to light theme'} aria-label={light ? 'Switch to dark theme' : 'Switch to light theme'} aria-pressed={light}><Icon name={light ? 'moon' : 'sun'} size={20} /></button>
            <div style={{ position: 'relative' }} ref={menuRef}>
              <button className="avatar" onClick={() => setMenu(!menu)} data-tip="Account & sign out" aria-haspopup="menu" aria-expanded={menu}>
                <span className="initials">{initials}</span>
                <span className="who"><b>{name}</b><small>{user.email}</small></span>
                <Icon name="down" size={18} />
              </button>
              {menu && (
                <div className="menu glass" role="menu">
                  <div className="who">{name}<br /><span className="small">{user.email} · {user.role}</span></div>
                  <button role="menuitem" onClick={signOut}>Sign out</button>
                </div>
              )}
            </div>
          </header>
          <div className="content">
            {children}
            {drawer && (
              <aside className="drawer glass" aria-label={drawer.label}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <span className="eyebrow">{drawer.eyebrow}</span>
                  <button className="iconbtn" onClick={() => setDrawer(null)} data-tip="Close panel" aria-label="Close panel"><Icon name="close" size={18} /></button>
                </div>
                {drawer.body}
              </aside>
            )}
          </div>
        </div>
      </div>
      {toast && <div className={`toast glass${toast.bad ? ' err' : ''}`} role="status">{toast.text}</div>}
    </Ctx.Provider>
  );
}
