'use client';
import { useCrumbs, useShell } from '../shell';
import { browserTz } from '../../lib/time';

export default function Settings() {
  useCrumbs(['Settings']);
  const { user } = useShell();
  return (
    <section className="panel glass scroll">
      <h2 className="serif" style={{ fontSize: 40, marginBottom: 18 }}>Settings</h2>
      <div className="rows" style={{ maxWidth: 520 }}>
        <div><span>Signed in as</span><span>{user.email}</span></div>
        <div><span>Role</span><span>{user.role}</span></div>
        <div><span>Your timezone</span><span>{browserTz()}</span></div>
      </div>
      <p className="muted small" style={{ maxWidth: 520 }}>Switch the theme from the account menu in the top right. Roles are set by an administrator; this build has no user management screen yet.</p>
    </section>
  );
}
