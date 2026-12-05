import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { categories, Empty, ErrorBox, Loading, PageHeader, titleCase, useApiQuery } from '../shared';

export function ChannelsPage() {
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

export function RunsPage() {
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

export function SettingsPage() {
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
