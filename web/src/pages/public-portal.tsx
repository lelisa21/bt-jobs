import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { categories, Empty, ErrorBox, safeWebUrl, titleCase } from '../shared';

export function PublicPortal() {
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
