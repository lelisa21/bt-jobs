import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { Empty, ErrorBox, Loading, PageHeader, Toast, useApiQuery } from '../shared';

export function Dashboard() {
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
