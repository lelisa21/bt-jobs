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
                  <small>{listingDateLabel(r)}</small>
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
            {selected.category === 'job' ? (
              <JobDetails opportunity={selected} />
            ) : (
              <GenericDetails opportunity={selected} />
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function listingDateLabel(row: any) {
  const publishedAt =
    row.published_at_source || row.data?.posted_at || row.data?.published_at;
  const value = publishedAt || row.first_seen_at;
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return 'Date unavailable';
  return `${publishedAt ? 'Posted' : 'Collected'} ${date.toLocaleDateString()}`;
}

function JobDetails({ opportunity }: { opportunity: any }) {
  const data = opportunity.data || {};
  const apply = opportunity.apply || data.apply || {};
  const originalUrl = safeWebUrl(opportunity.source_url);
  const applicationUrl = safeWebUrl(apply.url);
  const emails = (Array.isArray(apply.emails) ? apply.emails : [])
    .filter((value: unknown): value is string =>
      typeof value === 'string' &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
    )
    .map((email: string) => email.trim());
  const email = emails[0];
  const title = displayValue(data.title, 'Job opportunity');
  const emailSubject =
    displayValue(apply.emailSubject || apply.email_subject, `Application for ${title}`);
  const responsibilities = displayList(data.responsibilities);
  const extraRequirements = Array.isArray(data.extra_sections)
    ? data.extra_sections.flatMap((section: any) =>
        displayList(section?.items).map((item) =>
          section?.heading ? `${section.heading}: ${item}` : item
        )
      )
    : [];
  const requirements = [...displayList(data.requirements), ...extraRequirements];
  const hashtags = Array.isArray(data.hashtags)
    ? data.hashtags
        .map((value: unknown) =>
          `#${String(value).replace(/^#+/, '').replace(/[^A-Za-z0-9]/g, '')}`
        )
        .filter((value: string) => value.length > 1)
    : [];
  const applyUrl = email
    ? `mailto:${email}?subject=${encodeURIComponent(emailSubject)}`
    : applicationUrl || originalUrl;

  return (
    <div className="job-detail">
      <span className="badge">{titleCase(opportunity.category)}</span>
      <h2>💼 {title}</h2>
      <dl className="job-detail-meta">
        <JobField label="🏢 Company" value={data.company || data.organisation} />
        <JobField label="📍 Location" value={data.location || 'Addis Ababa'} />
        <JobField label="💼 Job Type" value={data.job_type || 'Full-time'} />
        <JobField label="🎓 Qualification" value={data.qualification} />
        <JobField label="🧑‍💻 Experience" value={data.experience} />
        <JobField label="👥 Vacancies" value={data.vacancies} />
        <JobField label="📅 Deadline" value={data.deadline || 'ASAP'} />
      </dl>

      <section className="job-detail-section">
        <h3>Job Overview</h3>
        <p>{displayValue(data.overview, 'See the original listing for role details.')}</p>
      </section>
      <JobListSection title="Key Responsibilities" items={responsibilities} />
      <JobListSection title="Requirements" items={requirements} />

      <section className="job-detail-section">
        <h3>How to Apply</h3>
        {email ? (
          <>
            <p>Send your updated CV, cover letter, and educational credentials to:</p>
            <p>
              📧{' '}
              <a href={`mailto:${email}?subject=${encodeURIComponent(emailSubject)}`}>
                {email}
              </a>
            </p>
            <p><b>Email Subject:</b> {emailSubject}</p>
          </>
        ) : applyUrl ? (
          <p>Apply 👉 <a href={applyUrl} target="_blank" rel="noreferrer">Here</a></p>
        ) : (
          <p>Open the original listing for application instructions.</p>
        )}
        {apply.instructions && <p>{apply.instructions}</p>}
      </section>

      <div className="job-detail-actions">
        {originalUrl && (
          <a className="secondary button-link" href={originalUrl} target="_blank" rel="noreferrer">
            View Details ↗
          </a>
        )}
        {applyUrl && (
          <a className="primary button-link" href={applyUrl} target="_blank" rel="noreferrer">
            {email ? 'Email to Apply ↗' : 'Apply Here ↗'}
          </a>
        )}
      </div>

      <footer className="job-detail-footer">
        <p>
          Follow <a href="https://t.me/BikatTech" target="_blank" rel="noreferrer">@BikatTech</a>
          {' '}for more technology jobs, internships, hackathons, and opportunities.
        </p>
        <p>#BikatTech {hashtags.join(' ') || '#TechnologyOpportunities'}</p>
      </footer>
    </div>
  );
}

function JobField({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="job-detail-field">
      <dt>{label}</dt>
      <dd>{displayValue(value)}</dd>
    </div>
  );
}

function JobListSection({ title, items }: { title: string; items: string[] }) {
  return (
    <section className="job-detail-section">
      <h3>{title}</h3>
      {items.length ? (
        <ul className="job-detail-list">
          {items.map((item, index) => <li key={`${title}-${index}`}>{item}</li>)}
        </ul>
      ) : (
        <p className="muted">Not specified by the source.</p>
      )}
    </section>
  );
}

function GenericDetails({ opportunity }: { opportunity: any }) {
  return (
    <>
      <span className="badge">{titleCase(opportunity.category)}</span>
      <h2>{opportunity.data?.title}</h2>
      <p className="muted">
        {opportunity.data?.company ||
          opportunity.data?.organisation ||
          opportunity.data?.provider}{' '}
        · {opportunity.data?.location}
      </p>
      <p>{opportunity.data?.overview}</p>
      {displayList(opportunity.data?.requirements).length > 0 && (
        <>
          <h3>Requirements</h3>
          <ul>
            {displayList(opportunity.data?.requirements).map((value, index) => (
              <li key={index}>{value}</li>
            ))}
          </ul>
        </>
      )}
      <h3>How to apply</h3>
      <p>
        {opportunity.apply?.instructions ||
          opportunity.data?.apply?.instructions ||
          'Open the original listing for application details.'}
      </p>
      {safeWebUrl(opportunity.apply?.url) && (
        <a
          className="primary button-link"
          href={safeWebUrl(opportunity.apply?.url)}
          target="_blank"
          rel="noreferrer"
        >
          Apply now ↗
        </a>
      )}
      {safeWebUrl(opportunity.source_url) && (
        <p>
          <a
            href={safeWebUrl(opportunity.source_url)}
            target="_blank"
            rel="noreferrer"
          >
            Original listing ↗
          </a>
        </p>
      )}
    </>
  );
}

function displayValue(value: unknown, fallback = 'Not specified'): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim() || fallback
    : fallback;
}

function displayList(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === 'string'
    ? value.split(/\r?\n/)
    : [];
  return values
    .map((item) => String(item).replace(/^\s*[-*•]\s*/, '').trim())
    .filter(Boolean);
}
