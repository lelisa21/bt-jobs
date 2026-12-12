import React, { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { categories, Empty, ErrorBox, Loading, PageHeader, sourcePayload, titleCase, Toast, useApiQuery } from '../shared';

export function SourcesPage() {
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

export function SourceEditor() {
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
                {['html', 'rss', 'api', 'sitemap', 'telegram', 'afriwork'].map((t) => (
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
