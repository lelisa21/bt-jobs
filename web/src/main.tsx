import React, { createContext, useContext, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BrowserRouter,
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api, ApiError, getSession, login, logout, type Session } from './api';
import './style.css';
import './brand.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 20_000 } },
});

const SessionContext = createContext<{
  session: Session | null;
  setSession: (s: Session | null) => void;
}>({ session: null, setSession: () => {} });

const useSession = () => useContext(SessionContext);

const sourcePayload = (f: any) => ({
  name: f.name,
  type: f.type,
  url: f.url,
  enabled: f.enabled,
  categories: f.categories,
  channel_id: f.channel_id || null,
  interval_minutes: Number(f.interval_minutes),
  max_items_per_run: Number(f.max_items_per_run),
  freshness_hours: Number(f.freshness_hours),
  respect_robots: f.respect_robots !== false,
  config: f.config || {},
});

const categories = [
  'job',
  'internship',
  'scholarship',
  'hackathon',
  'event',
  'opensource',
];

const titleCase = (s: string) =>
  s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const safeWebUrl = (value: any): string | undefined => {
  if (typeof value !== 'string') return;
  try {
    const u = new URL(value);
    return ['http:', 'https:'].includes(u.protocol) ? u.href : undefined;
  } catch {
    return;
  }
};

const useApiQuery = <T,>(key: unknown[], path: string, enabled = true) =>
  useQuery<T>({
    queryKey: key,
    queryFn: () => api<T>(path),
    enabled,
  });

function Toast({
  message,
  onClose,
}: {
  message: string;
  onClose: () => void;
}) {
  if (!message) return null;
  return (
    <div className="toast" role="status">
      <span>{message}</span>
      <button onClick={onClose} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}

function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as Error;
  return (
    <div className="notice error" role="alert">
      {e.message}
      {e instanceof ApiError && e.status === 0 ? (
        <span> The API will retry when you reload this page.</span>
      ) : null}
    </div>
  );
}

function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="loading" role="status">
      {label}
    </div>
  );
}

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

function PageHeader({
  eyebrow,
  title,
  subtitle,
  action,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {action && <div>{action}</div>}
    </div>
  );
}

function Dashboard() {
  const qc = useQueryClient();
  const { data, error, isLoading } = useApiQuery<any>(
    ['dashboard'],
    '/dashboard'
  );
  const { data: health } = useApiQuery<any>(['health'], '/health');
  const { data: settings } = useApiQuery<any>(
    ['dashboard-settings'],
    '/settings'
  );
  const automationEnabled = settings?.automation_enabled !== false;
  const [toast, setToast] = useState('');

  const automation = useMutation({
    mutationFn: (paused: boolean) =>
      api(paused ? '/automation/resume' : '/automation/pause', {
        method: 'POST',
        body: '{}',
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['dashboard-settings'] });
      setToast('Automation setting saved.');
    },
  });

  const run = useMutation({
    mutationFn: () =>
      api('/automation/run-all', { method: 'POST', body: '{}' }),
    onSuccess: () => setToast('Automation run started.'),
  });

  if (isLoading) return <Loading />;

  return (
    <>
      <PageHeader
        eyebrow="YOUR CONTROL ROOM"
        title="Overview"
        subtitle="A live view of collection, review and publishing."
        action={
          <button
            className="primary"
            onClick={() => run.mutate()}
            disabled={run.isPending}
          >
            ↻ Run all now
          </button>
        }
      />
      <ErrorBox error={error} />
      <div className="metric-grid">
        <Metric
          label="Opportunities"
          value={data?.counts?.opportunities ?? '—'}
          detail={`${data?.last24h ?? 0} discovered today`}
        />
        <Metric
          label="Publish queue"
          value={data?.counts?.queued ?? 0}
          detail="Waiting for channel delivery"
        />
        <Metric
          label="Sources"
          value={data?.counts?.sources ?? 0}
          detail={`${
            health?.sources?.filter((s: any) => s.status === 'healthy')
              .length ?? 0
          } healthy`}
        />
        <Metric
          label="Published this week"
          value={data?.last7d ?? 0}
          detail="From publish history"
        />
      </div>
      <div className="section-row">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">AUTOMATION</p>
              <h2>Collection status</h2>
            </div>
            <button
              className={
                automation.isPending
                  ? 'switch pending'
                  : `switch ${automationEnabled ? 'on' : ''}`
              }
              role="switch"
              aria-checked={automationEnabled}
              onClick={() => automation.mutate(!automationEnabled)}
            >
              {automationEnabled ? 'Running' : 'Paused'}
            </button>
          </div>
          <div className="health-line">
            <span className={`dot ${health?.db ? 'green' : 'red'}`} />
            <b>Database</b>
            <span>{health?.db ? 'Connected' : 'Unavailable'}</span>
          </div>
          <div className="health-line">
            <span
              className={`dot ${
                health?.telegram?.ok ? 'green' : 'amber'
              }`}
            />
            <b>Telegram</b>
            <span>
              {health?.telegram?.ok
                ? 'Verified'
                : health?.telegram?.configured
                ? 'Needs check'
                : 'Not configured'}
            </span>
          </div>
          <p className="muted small">
            Scheduler heartbeat:{' '}
            {health?.heartbeat?.at
              ? new Date(health.heartbeat.at).toLocaleString()
              : 'Not reported'}
          </p>
        </section>
        <section className="panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">LATEST RUN</p>
              <h2>Recent activity</h2>
            </div>
            <Link to="/admin/runs">All runs →</Link>
          </div>
          {data?.lastRun ? (
            <div>
              <div className="health-line">
                <b>{data.lastRun.trigger}</b>
                <span className="badge">{data.lastRun.status}</span>
              </div>
              <p className="muted">
                Started {new Date(data.lastRun.started_at).toLocaleString()}
              </p>
              <p>
                {data.lastRun.details?.errors?.length
                  ? data.lastRun.details.errors[0]
                  : 'No errors reported.'}
              </p>
            </div>
          ) : (
            <Empty text="No runs recorded yet." />
          )}
        </section>
      </div>
      <section className="panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">SOURCE HEALTH</p>
            <h2>Sources</h2>
          </div>
          <Link to="/admin/sources">Manage sources →</Link>
        </div>
        <SourceHealth rows={health?.sources || []} />
      </section>
      <Toast message={toast} onClose={() => setToast('')} />
    </>
  );
}

function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: React.ReactNode;
  detail: string;
}) {
  return (
    <div className="metric panel">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

function SourceHealth({ rows }: { rows: any[] }) {
  if (!rows.length)
    return <Empty text="Add a source to begin collecting opportunities." />;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Source</th>
            <th>Health</th>
            <th>Next run</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.name}</td>
              <td>
                <span className={`badge ${r.status}`}>{r.status}</span>
              </td>
              <td>
                {r.next_run_at
                  ? new Date(r.next_run_at).toLocaleString()
                  : '—'}
              </td>
              <td>
                <Link to={`/admin/sources/${r.id}`}>Open</Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SourcesPage() {
  const qc = useQueryClient();
  const { data, error, isLoading } = useApiQuery<any[]>(['sources'], '/sources');
  const [filter, setFilter] = useState('');
  const [toast, setToast] = useState('');

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api(`/sources/${id}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sources'] }),
  });

  const filtered = (data || []).filter((s) =>
    `${s.name} ${s.url} ${s.status}`
      .toLowerCase()
      .includes(filter.toLowerCase())
  );

  function exportJson() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data || [], null, 2)], {
        type: 'application/json',
      })
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bikat-sources.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importJson(file?: File) {
    if (!file) return;
    try {
      const rows = JSON.parse(await file.text());
      if (!Array.isArray(rows)) throw new Error('File must contain a JSON array');
      for (const r of rows) {
        const { id, ...source } = r;
        await api('/sources', {
          method: 'POST',
          body: JSON.stringify(source),
        });
      }
      await qc.invalidateQueries({ queryKey: ['sources'] });
      setToast(`Imported ${rows.length} source(s).`);
    } catch (e) {
      setToast((e as Error).message);
    }
  }

  if (isLoading) return <Loading />;

  return (
    <>
      <PageHeader
        eyebrow="COLLECTION"
        title="Sources"
        subtitle="Manage feeds, job boards and opportunity listings."
        action={
          <Link className="primary button-link" to="/admin/sources/new">
            ＋ Add source
          </Link>
        }
      />
      <ErrorBox error={error} />
      <div className="toolbar">
        <input
          aria-label="Search sources"
          placeholder="Search sources"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <div className="toolbar-actions">
          <label className="secondary button-link file-button">
            Import JSON
            <input
              type="file"
              accept="application/json,.json"
              onChange={(e) => importJson(e.target.files?.[0])}
            />
          </label>
          <button className="secondary" onClick={exportJson}>
            Export JSON
          </button>
        </div>
      </div>
      <section className="panel table-panel">
        {filtered.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name / URL</th>
                  <th>Type</th>
                  <th>Categories</th>
                  <th>Health</th>
                  <th>Last success</th>
                  <th>Failures</th>
                  <th>Enabled</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((s: any) => (
                  <tr key={s.id}>
                    <td>
                      <b>{s.name}</b>
                      <small className="table-sub">{s.url}</small>
                    </td>
                    <td>{s.type}</td>
                    <td>
                      {(s.categories || []).map(titleCase).join(', ')}
                    </td>
                    <td>
                      <span className={`badge ${s.status}`}>{s.status}</span>
                    </td>
                    <td>
                      {s.last_success_at
                        ? new Date(s.last_success_at).toLocaleDateString()
                        : '—'}
                    </td>
                    <td>{s.consecutive_failures || 0}</td>
                    <td>
                      <button
                        className={`switch compact ${s.enabled ? 'on' : ''}`}
                        role="switch"
                        aria-checked={s.enabled}
                        aria-label={`Enable ${s.name}`}
                        onClick={() =>
                          toggle.mutate({ id: s.id, enabled: !s.enabled })
                        }
                      >
                        {s.enabled ? 'On' : 'Off'}
                      </button>
                    </td>
                    <td className="row-actions">
                      <Link to={`/admin/sources/${s.id}`}>Edit</Link>
                      <button
                        className="text-button"
                        onClick={() => navDuplicate(s)}
                      >
                        Duplicate
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="No sources match. Add a source to get started." />
        )}
      </section>
      <Toast message={toast} onClose={() => setToast('')} />
    </>
  );
}

function navDuplicate(s: any) {
  const copy = { ...s, name: `${s.name} copy`, url: s.url };
  sessionStorage.setItem('duplicate-source', JSON.stringify(copy));
  window.location.href = '/admin/sources/new?duplicate=1';
}

function SourceEditor() {
  const { id } = useParams();
  const editing = Boolean(id);
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: source, isLoading } = useApiQuery<any>(
    ['source', id],
    `/sources/${id}`,
    false
  );
  const [form, setForm] = useState<any>({
    name: '',
    type: 'html',
    url: '',
    categories: ['job'],
    enabled: false,
    interval_minutes: 60,
    max_items_per_run: 30,
    freshness_hours: 72,
    respect_robots: true,
    config: {},
  });
  const [error, setError] = useState('');
  const [test, setTest] = useState<any>(null);
  const [testing, setTesting] = useState(false);

  React.useEffect(() => {
    if (editing) {
      api<any[]>('/sources')
        .then((rows) => {
          const found = rows.find((s) => s.id === id);
          if (found) setForm(found);
        })
        .catch((e) => setError(e.message));
    } else if (new URLSearchParams(location.search).get('duplicate')) {
      try {
        const copy = JSON.parse(
          sessionStorage.getItem('duplicate-source') || '{}'
        );
        delete copy.id;
        setForm((old: any) => ({ ...old, ...copy, enabled: false }));
        sessionStorage.removeItem('duplicate-source');
      } catch {}
    }
  }, [id]);

  const persisted = Boolean(form.id || id);
  const resourceId = form.id || id;

  const save = useMutation({
    mutationFn: () =>
      api(persisted ? `/sources/${resourceId}` : '/sources', {
        method: persisted ? 'PATCH' : 'POST',
        body: JSON.stringify(sourcePayload(form)),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sources'] });
      nav('/admin/sources');
    },
  });

  if (isLoading) return <Loading />;

  function toggleCategory(c: string) {
    setForm((old: any) => ({
      ...old,
      categories: old.categories.includes(c)
        ? old.categories.filter((x: string) => x !== c)
        : [...old.categories, c],
    }));
  }

  async function runTest() {
    setTesting(true);
    setTest(null);
    setError('');
    try {
      const saved = form.id
        ? form
        : editing
        ? form
        : await api<any>('/sources', {
            method: 'POST',
            body: JSON.stringify(
              sourcePayload({ ...form, enabled: false })
            ),
          });
      if (!form.id && !editing)
        setForm((old: any) => ({ ...old, id: saved.id }));
      setTest(
        await api(`/sources/${saved.id}/test`, {
          method: 'POST',
          body: '{}',
        })
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTesting(false);
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="SOURCE SETUP"
        title={editing ? 'Edit source' : 'Add a source'}
        subtitle="Configure where BikatTech should look for opportunities."
      />
      <ErrorBox error={error ? new Error(error) : null} />
      <form
        className="editor-grid"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <section className="panel form-panel">
          <h2>Source details</h2>
          <div className="form-grid">
            <label>
              Name
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label>
              Source type
              <select
                value={form.type}
                onChange={(e) => setForm({ ...form, type: e.target.value })}
              >
                {['html', 'rss', 'api', 'sitemap', 'telegram'].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <label className="span-2">
              URL
              <input
                required
                type="url"
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
                placeholder="https://example.com/jobs"
              />
            </label>
            <fieldset className="span-2">
              <legend>Categories</legend>
              <div className="check-row">
                {categories.map((c) => (
                  <label key={c} className="check">
                    <input
                      type="checkbox"
                      checked={(form.categories || []).includes(c)}
                      onChange={() => toggleCategory(c)}
                    />
                    {titleCase(c)}
                  </label>
                ))}
              </div>
            </fieldset>
            <label>
              Interval (minutes)
              <input
                type="number"
                min="5"
                max="10080"
                value={form.interval_minutes}
                onChange={(e) =>
                  setForm({
                    ...form,
                    interval_minutes: Number(e.target.value),
                  })
                }
              />
            </label>
            <label>
              Max items per run
              <input
                type="number"
                min="1"
                max="30"
                value={form.max_items_per_run}
                onChange={(e) =>
                  setForm({
                    ...form,
                    max_items_per_run: Number(e.target.value),
                  })
                }
              />
            </label>
            <label>
              Freshness (hours)
              <input
                type="number"
                min="1"
                value={form.freshness_hours}
                onChange={(e) =>
                  setForm({
                    ...form,
                    freshness_hours: Number(e.target.value),
                  })
                }
              />
            </label>
            <label>
              Link selector
              <input
                value={form.config?.linkSelector || ''}
                onChange={(e) =>
                  setForm({
                    ...form,
                    config: { ...form.config, linkSelector: e.target.value },
                  })
                }
                placeholder="a.job-link"
              />
            </label>
            <label className="span-2">
              Request headers (JSON)
              <textarea
                rows={3}
                value={JSON.stringify(form.config?.headers || {}, null, 2)}
                onChange={(e) => {
                  try {
                    setForm({
                      ...form,
                      config: {
                        ...form.config,
                        headers: JSON.parse(e.target.value),
                      },
                    });
                  } catch {}
                }}
              />
            </label>
            <label className="check span-2">
              <input
                type="checkbox"
                checked={form.respect_robots !== false}
                onChange={(e) =>
                  setForm({ ...form, respect_robots: e.target.checked })
                }
              />{' '}
              Respect robots.txt
            </label>
            <label className="check span-2">
              <input
                type="checkbox"
                checked={Boolean(form.enabled)}
                onChange={(e) =>
                  setForm({ ...form, enabled: e.target.checked })
                }
              />{' '}
              Enable this source after testing
            </label>
          </div>
          <div className="form-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => nav('/admin/sources')}
            >
              Cancel
            </button>
            <button
              type="button"
              className="secondary"
              onClick={runTest}
              disabled={testing || !form.url}
            >
              {testing ? 'Testing…' : 'Test source'}
            </button>
            <button className="primary" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save source'}
            </button>
          </div>
        </section>
        <section className="panel">
          <p className="eyebrow">TEST RESULTS</p>
          <h2>Preview before enabling</h2>
          {test ? (
            <>
              <p>{test.listed} item(s) listed</p>
              {test.unchanged && (
                <p className="muted">
                  Feed has not changed since its last check.
                </p>
              )}
              <div className="preview-list">
                {(test.previews || []).map((p: any, i: number) => (
                  <article key={i} className="preview-card">
                    <b>{p.title || p.url}</b>
                    <small>Listed: {p.listedUrl || '—'}</small>
                    <small>
                      Resolved: {p.url || '—'}
                      {p.source ? ` · Source: ${p.source}` : ''}
                    </small>
                    <small>
                      Page title:{' '}
                      {p.titleObserved === null
                        ? 'Unknown'
                        : p.titleObserved
                        ? 'Observed on page'
                        : 'Inherited from feed'}
                    </small>
                    <span
                      className={`badge ${
                        p.extracted ? 'healthy' : 'down'
                      }`}
                    >
                      {p.extracted ? 'Extracted' : 'Needs review'}
                    </span>
                    {p.rejectionCode && (
                      <p className="muted">Reason code: {p.rejectionCode}</p>
                    )}
                    {p.rejectionReason && <p>{p.rejectionReason}</p>}
                    <details>
                      <summary>Source and link diagnostics</summary>
                      <pre>
                        {JSON.stringify(
                          {
                            titleObserved: p.titleObserved,
                            sourceResolution: p.sourceResolution,
                            candidates: p.candidates || [],
                          },
                          null,
                          2
                        )}
                      </pre>
                    </details>
                    {p.preview && (
                      <pre>{JSON.stringify(p.preview, null, 2)}</pre>
                    )}
                  </article>
                ))}
              </div>
            </>
          ) : (
            <Empty text="Run a test to see listing and extraction previews." />
          )}
        </section>
      </form>
    </>
  );
}

function OpportunitiesPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') || 'discovered';
  const [q, setQ] = useState('');
  const qs = new URLSearchParams({ status, limit: '50' });
  if (q) qs.set('q', q);

  const { data, error, isLoading } = useApiQuery<any>(
    ['opportunities', status, q],
    `/opportunities?${qs}`
  );

  const tabs = [
    'discovered',
    'queued',
    'published',
    'rejected',
    'duplicate',
    'failed',
    'draft',
  ];
  const list = data?.items || [];

  return (
    <>
      <PageHeader
        eyebrow="REVIEW QUEUE"
        title="Opportunities"
        subtitle="Inspect classified listings, refine details and route approved posts."
        action={
          <Link
            className="primary button-link"
            to="/admin/opportunities/new"
          >
            ＋ Create manually
          </Link>
        }
      />
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={status === t}
            className={status === t ? 'active' : ''}
            onClick={() => {
              params.set('status', t);
              setParams(params);
            }}
          >
            {titleCase(t)}
          </button>
        ))}
      </div>
      <div className="toolbar">
        <input
          aria-label="Search opportunities"
          placeholder="Search title, company or keyword"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          aria-label="Category"
          onChange={(e) => {
            if (e.target.value) qs.set('category', e.target.value);
          }}
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </div>
      <ErrorBox error={error} />
      {isLoading ? (
        <Loading />
      ) : list.length ? (
        <div className="opportunity-list">
          {list.map((o: any) => (
            <OpportunityCard
              key={o.id}
              row={o}
              rejected={status === 'rejected'}
            />
          ))}
        </div>
      ) : (
        <Empty text={`No ${status} opportunities yet.`} />
      )}
    </>
  );
}

function OpportunityCard({
  row,
  rejected = false,
}: {
  row: any;
  rejected?: boolean;
}) {
  const qc = useQueryClient();
  const restore = useMutation({
    mutationFn: () =>
      api(`/opportunities/${row.id}/restore`, {
        method: 'POST',
        body: '{}',
      }),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['opportunities'] }),
  });

  return (
    <article className="panel opp-card">
      <div className="opp-main">
        <div className="opp-heading">
          <span className="badge">{titleCase(row.category)}</span>
          <span className={`badge ${row.status}`}>
            {titleCase(row.status)}
          </span>
        </div>
        <h2>
          <Link to={`/admin/opportunities/${row.id}`}>
            {row.data?.title || 'Untitled opportunity'}
          </Link>
        </h2>
        <p className="muted">
          {row.data?.company ||
            row.data?.organisation ||
            row.data?.provider ||
            'Organisation not listed'}{' '}
          · Seen{' '}
          {row.first_seen_at
            ? new Date(row.first_seen_at).toLocaleDateString()
            : '—'}
        </p>
        {rejected && (
          <div className="reject-reason">
            <b>{row.reject_code || 'REJECTED'}</b>
            <p>{row.reject_reason || 'No reason was recorded.'}</p>
            {row.data?.classification?.reasons?.length > 0 && (
              <small>
                Matched: {row.data.classification.reasons.join(', ')}
              </small>
            )}
          </div>
        )}
      </div>
      <div className="opp-actions">
        <Link
          className="secondary button-link"
          to={`/admin/opportunities/${row.id}`}
        >
          {rejected ? 'Review & edit' : 'Open'}
        </Link>
        {rejected && (
          <button
            className="primary"
            onClick={() => restore.mutate()}
            disabled={restore.isPending}
          >
            Restore
          </button>
        )}
      </div>
    </article>
  );
}

function OpportunityEditor() {
  const { id } = useParams();
  const editing = Boolean(id);
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: channels } = useApiQuery<any[]>(['channels'], '/channels');
  const [form, setForm] = useState<any>({
    category: 'job',
    data: {
      title: '',
      company: '',
      location: '',
      overview: '',
      requirements: [],
      responsibilities: [],
    },
    apply: { instructions: '', url: '', emails: [], phones: [] },
    source_url: 'https://example.com/opportunity',
  });
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const [notice, setNotice] = useState('');

  const { data: row, isLoading, error } = useQuery<any>({
    queryKey: ['opportunity', id],
    queryFn: () => api(`/opportunities/${id}`),
    enabled: editing,
  });

  React.useEffect(() => {
    if (row) setForm({ ...row, data: { ...row.data, apply: row.apply } });
  }, [row]);

  React.useEffect(() => {
    if (channels?.length && !channelIds.length)
      setChannelIds(
        channels.filter((c) => c.enabled).slice(0, 1).map((c) => c.id)
      );
  }, [channels]);

  const save = useMutation({
    mutationFn: () =>
      editing
        ? api(`/opportunities/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({
              category: form.category,
              data: form.data,
              apply: form.apply,
              deadline: form.deadline || null,
              status: 'draft',
            }),
          })
        : api('/opportunities', {
            method: 'POST',
            body: JSON.stringify({ ...form, status: 'draft' }),
          }),
    onSuccess: async (saved: any) => {
      const actualId = id || saved.id;
      await qc.invalidateQueries({ queryKey: ['opportunities'] });
      if (!editing) nav(`/admin/opportunities/${actualId}`);
      else setNotice('Draft saved.');
    },
  });

  const publish = useMutation({
    mutationFn: async () => {
      const saved = await save.mutateAsync();
      const actualId = id || saved.id;
      return api(`/opportunities/${actualId}/publish`, {
        method: 'POST',
        body: JSON.stringify({
          channel_ids: channelIds,
          scheduled_for: form.scheduled_for
            ? new Date(form.scheduled_for).toISOString()
            : undefined,
        }),
      });
    },
    onSuccess: () => {
      setNotice(
        form.scheduled_for
          ? 'Opportunity scheduled.'
          : 'Added to the publish queue.'
      );
      qc.invalidateQueries({ queryKey: ['opportunities'] });
    },
  });

  const previewQuery = useQuery<any>({
    queryKey: ['opportunity-preview', form, channelIds],
    queryFn: () =>
      api('/opportunities/preview', {
        method: 'POST',
        body: JSON.stringify({
          category: form.category,
          data: form.data,
          apply: form.apply,
          source_url: form.source_url || row?.source_url,
          channel_id: channelIds[0],
        }),
      }),
    enabled: Boolean(form.data.title),
  });

  if (isLoading) return <Loading />;

  const preview = previewQuery.data || row?.preview;

  const updateData = (key: string, value: any) =>
    setForm((f: any) => ({ ...f, data: { ...f.data, [key]: value } }));

  return (
    <>
      <PageHeader
        eyebrow={editing ? 'OPPORTUNITY EDITOR' : 'MANUAL ENTRY'}
        title={
          form.data.title ||
          (editing ? 'Edit opportunity' : 'Create opportunity')
        }
        subtitle="Edit the structured listing and review its Telegram rendering."
      />
      <ErrorBox error={error || save.error || publish.error} />
      {notice && <div className="notice success">{notice}</div>}
      <div className="editor-grid">
        <section className="panel form-panel">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <div className="form-grid">
              <label>
                Category
                <select
                  value={form.category}
                  onChange={(e) =>
                    setForm({ ...form, category: e.target.value })
                  }
                >
                  {categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label>
                Title
                <input
                  required
                  value={form.data.title || ''}
                  onChange={(e) => updateData('title', e.target.value)}
                />
              </label>
              <label>
                Company / organisation
                <input
                  value={
                    form.data.company ||
                    form.data.organisation ||
                    form.data.provider ||
                    ''
                  }
                  onChange={(e) =>
                    updateData(
                      form.category === 'scholarship' ? 'provider' : 'company',
                      e.target.value
                    )
                  }
                />
              </label>
              <label>
                Location
                <input
                  value={form.data.location || ''}
                  onChange={(e) => updateData('location', e.target.value)}
                />
              </label>
              <label>
                Deadline
                <input
                  type="date"
                  value={form.deadline || ''}
                  onChange={(e) =>
                    setForm({ ...form, deadline: e.target.value })
                  }
                />
              </label>
              <label className="span-2">
                Overview
                <textarea
                  rows={4}
                  value={form.data.overview || ''}
                  onChange={(e) => updateData('overview', e.target.value)}
                />
              </label>
              <label className="span-2">
                Requirements (one per line)
                <textarea
                  rows={4}
                  value={(form.data.requirements || []).join('\n')}
                  onChange={(e) =>
                    updateData(
                      'requirements',
                      e.target.value.split('\n').filter(Boolean)
                    )
                  }
                />
              </label>
              <label className="span-2">
                Application instructions
                <textarea
                  rows={3}
                  value={form.apply.instructions || ''}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      apply: {
                        ...form.apply,
                        instructions: e.target.value,
                      },
                    })
                  }
                />
              </label>
              <label className="span-2">
                Application URL
                <input
                  type="url"
                  value={form.apply.url || ''}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      apply: { ...form.apply, url: e.target.value },
                    })
                  }
                />
              </label>
              {!editing && (
                <label className="span-2">
                  Original listing URL
                  <input
                    required
                    type="url"
                    value={form.source_url}
                    onChange={(e) =>
                      setForm({ ...form, source_url: e.target.value })
                    }
                  />
                </label>
              )}
              <fieldset className="span-2">
                <legend>Publish channels</legend>
                <div className="check-row">
                  {(channels || [])
                    .filter((c) => c.enabled)
                    .map((c) => (
                      <label className="check" key={c.id}>
                        <input
                          type="checkbox"
                          checked={channelIds.includes(c.id)}
                          onChange={(e) =>
                            setChannelIds(
                              e.target.checked
                                ? [...channelIds, c.id]
                                : channelIds.filter((x) => x !== c.id)
                            )
                          }
                        />
                        {c.name}
                      </label>
                    ))}
                  {!channels?.some((c) => c.enabled) && (
                    <span className="muted">
                      No enabled channels configured.
                    </span>
                  )}
                </div>
              </fieldset>
            </div>
            <label className="span-2">
              Schedule for (optional)
              <input
                type="datetime-local"
                value={form.scheduled_for || ''}
                onChange={(e) =>
                  setForm({ ...form, scheduled_for: e.target.value })
                }
              />
            </label>
            <div className="form-actions">
              <Link
                className="secondary button-link"
                to="/admin/opportunities"
              >
                Cancel
              </Link>
              <button
                className="secondary"
                type="submit"
                disabled={save.isPending}
              >
                Save draft
              </button>
              <button
                className="primary"
                type="button"
                disabled={publish.isPending || !channelIds.length}
                onClick={() => publish.mutate()}
              >
                {publish.isPending
                  ? 'Queueing…'
                  : form.scheduled_for
                  ? 'Schedule'
                  : 'Publish now'}
              </button>
            </div>
          </form>
        </section>
        <aside className="panel preview-panel">
          <p className="eyebrow">TELEGRAM PREVIEW</p>
          <h2>Rendered messages</h2>
          {preview?.messages?.length ? (
            preview.messages.map((m: any, i: number) => (
              <div className="telegram-preview" key={i}>
                <span>Message {i + 1}</span>
                <pre>{m.text.replace(/<[^>]+>/g, '')}</pre>
                {m.buttons && (
                  <div className="fake-button">
                    {m.buttons.inline_keyboard
                      ?.flat()
                      .map((b: any) => b.text)
                      .join(' · ')}
                  </div>
                )}
              </div>
            ))
          ) : (
            <div className="telegram-preview">
              <span>Live preview</span>
              <pre>
                {form.data.title
                  ? `${form.data.title}\n${form.data.company || ''}\n${
                      form.data.overview || ''
                    }\n${form.apply.instructions || ''}`
                  : 'Fill in the opportunity to see the message preview.'}
              </pre>
            </div>
          )}
          <p className="muted small">
            Messages split to fit Telegram limits. HTML is rendered as text
            here for a safe preview.
          </p>
          {row?.events?.length > 0 && (
            <>
              <h3>Timeline</h3>
              <ol className="timeline">
                {row.events.map((ev: any) => (
                  <li key={ev.id}>
                    <b>{ev.message}</b>
                    <small>{new Date(ev.at).toLocaleString()}</small>
                  </li>
                ))}
              </ol>
            </>
          )}
        </aside>
      </div>
    </>
  );
}

function ChannelsPage() {
  const qc = useQueryClient();
  const { data: channels, error, isLoading } = useApiQuery<any[]>(
    ['channels'],
    '/channels'
  );
  const [form, setForm] = useState<any>({
    name: '',
    telegram_chat_id: '',
    handle: '',
    categories: ['job'],
    enabled: false,
    max_posts_per_hour: 6,
    follow_footer: '',
  });
  const [result, setResult] = useState('');

  const create = useMutation({
    mutationFn: () =>
      api('/channels', {
        method: 'POST',
        body: JSON.stringify(form),
      }),
    onSuccess: () => {
      setForm({
        name: '',
        telegram_chat_id: '',
        handle: '',
        categories: ['job'],
        enabled: false,
        max_posts_per_hour: 6,
        follow_footer: '',
      });
      qc.invalidateQueries({ queryKey: ['channels'] });
    },
  });

  const verify = useMutation({
    mutationFn: (id: string) =>
      api<any>(`/channels/${id}/verify`, {
        method: 'POST',
        body: '{}',
      }),
    onSuccess: (r) =>
      setResult(`Verified ${r.chat?.title || 'channel'} — bot can post.`),
    onError: (e) => setResult((e as Error).message),
  });

  if (isLoading) return <Loading />;

  return (
    <>
      <PageHeader
        eyebrow="DELIVERY"
        title="Channels & Telegram"
        subtitle="Choose where each category gets published."
      />
      <ErrorBox error={error || create.error} />
      {result && <div className="notice">{result}</div>}
      <div className="section-row">
        <section className="panel">
          <h2>Configured channels</h2>
          {channels?.length ? (
            <div className="channel-list">
              {channels.map((c) => (
                <article className="channel-row" key={c.id}>
                  <div>
                    <b>{c.name}</b>
                    <small>
                      {c.telegram_chat_id}{' '}
                      {c.handle ? `· ${c.handle}` : ''}
                    </small>
                    <div className="chips">
                      {(c.categories || []).map((x: string) => (
                        <span className="badge" key={x}>
                          {titleCase(x)}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span
                      className={`badge ${
                        c.enabled ? 'healthy' : 'down'
                      }`}
                    >
                      {c.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                    <button
                      className="secondary"
                      onClick={() => verify.mutate(c.id)}
                      disabled={verify.isPending}
                    >
                      Verify bot
                    </button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <Empty text="No Telegram channels configured." />
          )}
        </section>
        <section className="panel">
          <h2>Add a channel</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
            className="stack"
          >
            <label>
              Display name
              <input
                required
                value={form.name}
                onChange={(e) =>
                  setForm({ ...form, name: e.target.value })
                }
              />
            </label>
            <label>
              Telegram chat ID
              <input
                required
                value={form.telegram_chat_id}
                onChange={(e) =>
                  setForm({ ...form, telegram_chat_id: e.target.value })
                }
                placeholder="@channel or -100…"
              />
            </label>
            <label>
              Handle
              <input
                value={form.handle}
                onChange={(e) =>
                  setForm({ ...form, handle: e.target.value })
                }
              />
            </label>
            <label>
              Categories
              <select
                multiple
                value={form.categories}
                onChange={(e) =>
                  setForm({
                    ...form,
                    categories: Array.from(
                      e.target.selectedOptions,
                      (o) => o.value
                    ),
                  })
                }
              >
                {categories.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              Posts per hour
              <input
                type="number"
                min="1"
                max="60"
                value={form.max_posts_per_hour}
                onChange={(e) =>
                  setForm({
                    ...form,
                    max_posts_per_hour: Number(e.target.value),
                  })
                }
              />
            </label>
            <label>
              Footer text
              <textarea
                value={form.follow_footer}
                onChange={(e) =>
                  setForm({ ...form, follow_footer: e.target.value })
                }
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) =>
                  setForm({ ...form, enabled: e.target.checked })
                }
              />{' '}
              Enable routing
            </label>
            <button className="primary">Add channel</button>
          </form>
        </section>
      </div>
    </>
  );
}

function RunsPage() {
  const { data: runs, error, isLoading } = useApiQuery<any>(
    ['runs'],
    '/runs?limit=100'
  );
  const { data: logs } = useApiQuery<any>(['logs'], '/logs?limit=100');

  function download() {
    const rows = [
      ['At', 'Status', 'Title', 'Company', 'Source'],
      ...(logs?.items || []).map((r: any) => [
        r.at,
        r.status,
        r.title,
        r.company,
        r.sourceUrl,
      ]),
    ];
    const csv = rows
      .map((r) =>
        r
          .map((v: any) => `"${String(v || '').replace(/"/g, '""')}"`)
          .join(',')
      )
      .join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'bikat-run-logs.csv';
    a.click();
  }

  if (isLoading) return <Loading />;

  return (
    <>
      <PageHeader
        eyebrow="OBSERVABILITY"
        title="Runs & logs"
        subtitle="Review collection history and publishing events."
        action={
          <button className="secondary" onClick={download}>
            Export logs CSV
          </button>
        }
      />
      <ErrorBox error={error} />
      <section className="panel">
        <h2>Run history</h2>
        {runs?.items?.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Trigger</th>
                  <th>Status</th>
                  <th>Listed</th>
                  <th>New</th>
                  <th>Queued posts</th>
                  <th>Deliveries</th>
                  <th>Rejected</th>
                  <th>Errors</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {runs.items.map((r: any) => (
                  <tr key={r.id}>
                    <td>
                      {new Date(r.started_at).toLocaleString()}
                    </td>
                    <td>{r.trigger}</td>
                    <td>
                      <span className="badge">{r.status}</span>
                    </td>
                    <td>{r.listed}</td>
                    <td>{r.new}</td>
                    <td>
                      {r.queued_posts || r.details?.queuedPosts || 0}
                    </td>
                    <td>{r.queued || r.details?.queued || 0}</td>
                    <td>{r.rejected}</td>
                    <td>{r.errors}</td>
                    <td>
                      <details>
                        <summary>Events</summary>
                        <pre>
                          {JSON.stringify(r.details, null, 2)}
                        </pre>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="No runs have been recorded." />
        )}
      </section>
      <section className="panel">
        <h2>Publish logs</h2>
        {logs?.items?.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>At</th>
                  <th>Status</th>
                  <th>Title</th>
                  <th>Company</th>
                  <th>Channel</th>
                </tr>
              </thead>
              <tbody>
                {logs.items.map((r: any, i: number) => (
                  <tr key={i}>
                    <td>{new Date(r.at).toLocaleString()}</td>
                    <td>{r.status}</td>
                    <td>{r.title}</td>
                    <td>{r.company || '—'}</td>
                    <td>{r.channelId || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="No publish logs." />
        )}
      </section>
    </>
  );
}

function SettingsPage() {
  const qc = useQueryClient();
  const { data, error, isLoading } = useApiQuery<any>(
    ['settings'],
    '/settings'
  );
  const [form, setForm] = useState<any>(null);
  const [notice, setNotice] = useState('');

  React.useEffect(() => {
    if (data && !form)
      setForm({
        ...data,
        classification_keywords: data.classification_keywords || {},
      });
  }, [data]);

  const save = useMutation({
    mutationFn: () => {
      const body: any = {
        automation_enabled: form.automation_enabled,
        posting_enabled: form.posting_enabled,
        dry_run: form.dry_run,
        ai_enabled: form.ai_enabled,
        OPENROUTER_ENABLED: form.OPENROUTER_ENABLED,
        max_posts_per_run: Number(form.max_posts_per_run),
        classification_keywords: form.classification_keywords,
        GEMINI_MODEL: form.GEMINI_MODEL,
        OPENROUTER_MODEL: form.OPENROUTER_MODEL,
      };
      for (const k of [
        'TELEGRAM_BOT_TOKEN',
        'GEMINI_API_KEY',
        'OPENROUTER_API_KEY',
        'TICK_TOKEN',
      ])
        if (form[k + '_input']) body[k] = form[k + '_input'];
      return api('/settings', {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => {
      setNotice('Settings saved. Secret values are not shown again.');
      qc.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  if (isLoading || !form) return <Loading />;

  function field(k: string, label: string) {
    return (
      <label className="check setting-toggle">
        <input
          type="checkbox"
          checked={Boolean(form[k])}
          onChange={(e) =>
            setForm({ ...form, [k]: e.target.checked })
          }
        />
        <span>
          <b>{label}</b>
          <small>{form[k] ? 'Enabled' : 'Disabled'}</small>
        </span>
      </label>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="CONFIGURATION"
        title="Settings"
        subtitle="Control automation and classification. Secret values are write-only."
      />
      <ErrorBox error={error || save.error} />
      {notice && <div className="notice success">{notice}</div>}
      <div className="section-row settings-columns">
        <section className="panel">
          <h2>Runtime</h2>
          {field('automation_enabled', 'Automation enabled')}
          {field('posting_enabled', 'Telegram posting enabled')}
          {field('dry_run', 'Dry-run mode')}
          {field('ai_enabled', 'Optional AI enhancement enabled')}
          {field('OPENROUTER_ENABLED', 'OpenRouter fallback enabled')}
          <label>
            Maximum posts per run
            <input
              type="number"
              min="1"
              max="50"
              value={form.max_posts_per_run || 5}
              onChange={(e) =>
                setForm({ ...form, max_posts_per_run: e.target.value })
              }
            />
          </label>
          <label>
            Gemini model
            <input
              maxLength={128}
              value={form.GEMINI_MODEL || ''}
              onChange={(e) =>
                setForm({ ...form, GEMINI_MODEL: e.target.value })
              }
              placeholder="gemini model identifier"
            />
          </label>
          <label>
            OpenRouter model
            <input
              maxLength={128}
              value={form.OPENROUTER_MODEL || ''}
              onChange={(e) =>
                setForm({ ...form, OPENROUTER_MODEL: e.target.value })
              }
              placeholder="provider/model identifier"
            />
          </label>
          <p className="muted small">
            Timezone: Africa/Addis_Ababa (configured by server environment).
          </p>
        </section>
        <section className="panel">
          <h2>Private credentials</h2>
          <p className="muted">
            Leave blank to keep the current value. Values are never returned
            by the API.
          </p>
          {[
            ['TELEGRAM_BOT_TOKEN', 'Telegram bot token'],
            ['GEMINI_API_KEY', 'Gemini API key'],
            ['OPENROUTER_API_KEY', 'OpenRouter API key'],
            ['TICK_TOKEN', 'Automation tick token'],
          ].map(([key, label]) => (
            <label key={key}>
              {label}
              <span className="secret-state">
                {form[key]?.configured ? 'Configured' : 'Not configured'}
              </span>
              <input
                type="password"
                autoComplete="new-password"
                value={form[`${key}_input`] || ''}
                onChange={(e) =>
                  setForm({
                    ...form,
                    [`${key}_input`]: e.target.value,
                  })
                }
                placeholder="Write a new value to replace"
              />
            </label>
          ))}
        </section>
        <section className="panel span-all">
          <h2>Classification keyword configuration</h2>
          <p className="muted">
            Edit positive and negative terms or category-specific cues using
            the classifier’s JSON format.
          </p>
          <label>
            Keyword settings JSON
            <textarea
              className="code-input"
              rows={14}
              value={JSON.stringify(form.classification_keywords, null, 2)}
              onChange={(e) => {
                try {
                  setForm({
                    ...form,
                    classification_keywords: JSON.parse(e.target.value),
                  });
                } catch {}
              }}
            />
          </label>
        </section>
      </div>
      <div className="sticky-actions">
        <button
          className="primary"
          onClick={() => save.mutate()}
          disabled={save.isPending}
        >
          {save.isPending ? 'Saving…' : 'Save settings'}
        </button>
      </div>
    </>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="empty-state">
      <span className="empty-mark">✳</span>
      <p>{text}</p>
    </div>
  );
}

function PublicPortal() {
  const [query, setQuery] = useState('');
  const [location, setLocation] = useState('');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<any>(null);

  const { data, error, isLoading } = useQuery<any>({
    queryKey: ['public-opportunities'],
    queryFn: () => api('/public/opportunities?limit=100'),
  });

  const rows = (data?.items || []).filter((r: any) => {
    const d = r.data || {};
    const text = [
      d.title,
      d.company,
      d.organisation,
      d.provider,
      d.overview,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return (
      (!query || text.includes(query.toLowerCase())) &&
      (!location ||
        String(d.location || '')
          .toLowerCase()
          .includes(location.toLowerCase())) &&
      (!category || r.category === category)
    );
  });

  const size = 12;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const visible = rows.slice(page * size, (page + 1) * size);

  return (
    <div className="public-site">
      <header className="public-header">
        <Link to="/" className="brand">
          <span className="brand-mark">B</span>BikatTech{' '}
          <span className="muted">Opportunities</span>
        </Link>
        <nav>
          <a
            href="https://bikatech-cv-studio.vercel.app/builder"
            target="_blank"
            rel="noreferrer"
          >
            Build your CV ↗
          </a>
          <a
            href="https://t.me/BikatTech"
            target="_blank"
            rel="noreferrer"
          >
            Telegram ↗
          </a>
          <Link to="/admin">Admin</Link>
        </nav>
      </header>
      <main className="public-main">
        <section className="public-hero">
          <p className="eyebrow">ETHIOPIA · TECHNOLOGY CAREERS</p>
          <h1>Find your next opportunity.</h1>
          <p>
            A focused collection of technology jobs, learning programs, events
            and open-source opportunities.
          </p>
          <small>
            Listings link to their original sources. Confirm details with the
            organizer before applying.
          </small>
        </section>
        <section
          className="public-search"
          aria-label="Search opportunities"
        >
          <label>
            Search roles
            <input
              value={query}
              onChange={(e) => {
                setPage(0);
                setQuery(e.target.value);
              }}
              placeholder="Title, company or skill"
            />
          </label>
          <label>
            Location
            <input
              value={location}
              onChange={(e) => {
                setPage(0);
                setLocation(e.target.value);
              }}
              placeholder="City or region"
            />
          </label>
          <label>
            Category
            <select
              value={category}
              onChange={(e) => {
                setPage(0);
                setCategory(e.target.value);
              }}
            >
              <option value="">All categories</option>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <button
            className="secondary"
            onClick={() => {
              setQuery('');
              setLocation('');
              setCategory('');
              setPage(0);
            }}
          >
            Clear filters
          </button>
        </section>
        <div className="public-title">
          <div>
            <p className="eyebrow">OPEN OPPORTUNITIES</p>
            <h2>Latest listings</h2>
          </div>
          <span>{rows.length} opportunities</span>
        </div>
        <ErrorBox error={error} />
        {isLoading ? (
          <div className="notice">Server is waking up, retrying…</div>
        ) : visible.length ? (
          <div className="public-grid">
            {visible.map((r: any) => (
              <article className="public-card" key={r.id}>
                <div className="opp-heading">
                  <span className="badge">
                    {titleCase(r.category)}
                  </span>
                  <small>
                    {new Date(r.first_seen_at).toLocaleDateString()}
                  </small>
                </div>
                <p className="job-company">
                  {r.data?.company ||
                    r.data?.organisation ||
                    r.data?.provider ||
                    'Opportunity'}
                </p>
                <h3>
                  <button
                    className="title-button"
                    onClick={() => setSelected(r)}
                  >
                    {r.data?.title || 'Untitled opportunity'}
                  </button>
                </h3>
                <p className="muted">
                  {r.data?.location || 'Location not specified'}
                  {r.data?.job_type ? ` · ${r.data.job_type}` : ''}
                </p>
                <p className="clamp">
                  {r.data?.overview ||
                    'Open to view details and application information.'}
                </p>
                <button
                  className="text-link"
                  onClick={() => setSelected(r)}
                >
                  View details →
                </button>
              </article>
            ))}
          </div>
        ) : (
          <Empty text="No matching opportunities. Try clearing the filters." />
        )}
        <div className="pagination">
          <button
            className="secondary"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            ← Previous
          </button>
          <span>
            Page {page + 1} of {pages}
          </span>
          <button
            className="secondary"
            disabled={page + 1 >= pages}
            onClick={() => setPage(page + 1)}
          >
            Next →
          </button>
        </div>
      </main>
      <footer className="public-footer">
        <span>© BikatTech · Listings sourced from public sites</span>
        <a
          href="https://bikatech-cv-studio.vercel.app/"
          target="_blank"
          rel="noreferrer"
        >
          Open CV Studio ↗
        </a>
      </footer>
      {selected && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setSelected(null)}
        >
          <section
            className="modal panel"
            role="dialog"
            aria-modal="true"
            aria-label="Opportunity details"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="modal-close"
              onClick={() => setSelected(null)}
              aria-label="Close details"
            >
              ×
            </button>
            <span className="badge">
              {titleCase(selected.category)}
            </span>
            <h2>{selected.data?.title}</h2>
            <p className="muted">
              {selected.data?.company ||
                selected.data?.organisation ||
                selected.data?.provider}{' '}
              · {selected.data?.location}
            </p>
            <p>{selected.data?.overview}</p>
            {selected.data?.requirements?.length > 0 && (
              <>
                <h3>Requirements</h3>
                <ul>
                  {selected.data.requirements.map(
                    (v: string, i: number) => (
                      <li key={i}>{v}</li>
                    )
                  )}
                </ul>
              </>
            )}
            <h3>How to apply</h3>
            <p>
              {selected.apply?.instructions ||
                selected.data?.apply?.instructions ||
                'Open the original listing for application details.'}
            </p>
            {selected.apply?.url && (
              <a
                className="primary button-link"
                href={safeWebUrl(selected.apply.url)}
                target="_blank"
                rel="noreferrer"
              >
                Apply now ↗
              </a>
            )}
            <p>
              <a
                href={safeWebUrl(selected.source_url)}
                target="_blank"
                rel="noreferrer"
              >
                Original listing ↗
              </a>
            </p>
          </section>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);