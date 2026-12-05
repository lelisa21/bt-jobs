import React, { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { categories, Empty, ErrorBox, Loading, PageHeader, titleCase, useApiQuery } from '../shared';

export function OpportunitiesPage() {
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

export function OpportunityEditor() {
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
