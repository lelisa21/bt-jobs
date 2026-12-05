import React, { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getSession, login, logout, type Session } from './api';
import { ErrorBox, Loading, SessionContext, useSession } from './shared';
import { Dashboard } from './pages/overview';
import { SourceEditor, SourcesPage } from './pages/source-management';
import { OpportunityEditor, OpportunitiesPage } from './pages/opportunities';
import { ChannelsPage, RunsPage, SettingsPage } from './pages/delivery-settings';
import { PublicPortal } from './pages/public-portal';
import './style.css';
import './brand.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 20_000 } },
});

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [checked, setChecked] = useState(false);

  React.useEffect(() => {
    getSession()
      .then(setSession)
      .catch(() => setSession(null))
      .finally(() => setChecked(true));
  }, []);

  const ctx = useMemo(() => ({ session, setSession }), [session]);

  return (
    <QueryClientProvider client={queryClient}>
      <SessionContext.Provider value={ctx}>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<PublicPortal />} />
            <Route path="/admin/login" element={<LoginPage />} />
            <Route
              path="/admin/*"
              element={
                !checked ? (
                  <Loading />
                ) : session ? (
                  <AdminShell />
                ) : (
                  <Navigate to="/admin/login" replace />
                )
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </SessionContext.Provider>
    </QueryClientProvider>
  );
}

function LoginPage() {
  const { session, setSession } = useSession();
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (session) return <Navigate to="/admin" replace />;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      setSession(await login(email, password));
      nav('/admin');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-wrap">
      <Link className="brand" to="/">
        <span className="brand-mark">B</span>BikatTech{' '}
        <span className="muted">Admin</span>
      </Link>
      <form className="panel login-card" onSubmit={submit}>
        <p className="eyebrow">ADMIN WORKSPACE</p>
        <h1>Welcome back</h1>
        <p className="muted">Sign in to manage sources and opportunities.</p>
        <ErrorBox error={error ? new Error(error) : null} />
        <label>
          Email
          <input
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
        <label>
          Password
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        <button className="primary full" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <Link className="quiet-link" to="/">
          Return to public listings
        </Link>
      </form>
    </main>
  );
}

function AdminShell() {
  const { session, setSession } = useSession();
  const nav = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const links = [
    ['/admin', 'Overview'],
    ['/admin/sources', 'Sources'],
    ['/admin/opportunities', 'Opportunities'],
    ['/admin/opportunities/new', 'Create manually'],
    ['/admin/channels', 'Channels'],
    ['/admin/runs', 'Runs & logs'],
    ['/admin/settings', 'Settings'],
  ];

  async function signOut() {
    try {
      await logout();
    } catch {}
    setSession(null);
    nav('/admin/login');
  }

  return (
    <div className="admin-layout">
      <aside className={`sidebar ${mobileOpen ? 'open' : ''}`}>
        <Link to="/" className="brand">
          <span className="brand-mark">B</span>
          <span>
            BikatTech<small>OPPORTUNITY DESK</small>
          </span>
        </Link>
        <nav aria-label="Admin navigation">
          {links.map(([url, label]) => (
            <NavLink
              key={url}
              to={url}
              end={url === '/admin'}
              onClick={() => setMobileOpen(false)}
            >
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="side-bottom">
          <a href="/" className="quiet-link">
            View public site ↗
          </a>
          <span className="user-email">{session?.user.email}</span>
          <button className="ghost" onClick={signOut}>
            Sign out
          </button>
        </div>
      </aside>
      <div className="admin-main">
        <header className="topbar">
          <button
            className="menu-toggle"
            onClick={() => setMobileOpen(!mobileOpen)}
            aria-label="Toggle navigation"
          >
            ☰
          </button>
          <span>Control room</span>
          <span className="status-pill">
            <i /> Session active
          </span>
        </header>
        <main className="page">
          <Routes>
            <Route index element={<Dashboard />} />
            <Route path="sources" element={<SourcesPage />} />
            <Route path="sources/new" element={<SourceEditor />} />
            <Route path="sources/:id" element={<SourceEditor />} />
            <Route path="opportunities" element={<OpportunitiesPage />} />
            <Route path="opportunities/new" element={<OpportunityEditor />} />
            <Route path="opportunities/:id" element={<OpportunityEditor />} />
            <Route path="channels" element={<ChannelsPage />} />
            <Route path="runs" element={<RunsPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
