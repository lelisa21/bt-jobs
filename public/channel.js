(() => {
  const MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;
  const list = document.querySelector('#feed-list');
  const status = document.querySelector('#feed-status');
  const count = document.querySelector('#feed-count');
  const updated = document.querySelector('#feed-updated');

  function isCurrent(job) {
    const today = new Date().toISOString().slice(0, 10);
    if (job.deadlineIso && job.deadlineIso < today) return false;
    const lastSeen = Date.parse(job.lastSeenAt || '');
    return Number.isFinite(lastSeen) && Date.now() - lastSeen <= MAX_AGE_MS;
  }

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined && value !== null) node.textContent = value;
    return node;
  }

  function buildCard(job) {
    const card = element('article', 'job-card');
    const top = element('div', 'job-card-top');
    const heading = element('div');
    heading.append(
      element('p', 'job-company', job.company || 'Company not listed')
    );
    const title = element('h3', 'job-title');
    const titleLink = element('a', '', job.title);
    titleLink.href = `./?job=${encodeURIComponent(job.id)}`;
    title.append(titleLink);
    heading.append(title);
    top.append(heading);
    if (job.jobType) top.append(element('span', 'job-type', job.jobType));
    card.append(top);

    const meta = [job.location, job.workArrangement].filter(Boolean);
    if (meta.length) {
      const details = element('div', 'job-meta');
      for (const value of meta) details.append(element('span', '', value));
      card.append(details);
    }

    if (job.overview) card.append(element('p', 'job-overview', job.overview));

    const bottom = element('div', 'job-card-bottom');
    bottom.append(element('span', 'deadline', job.deadline ? `Deadline: ${job.deadline}` : ''));
    const details = element('a', 'details-link', 'View full post →');
    details.href = `./?job=${encodeURIComponent(job.id)}`;
    bottom.append(details);
    card.append(bottom);
    return card;
  }

  async function start() {
    try {
      const response = await fetch('./data/jobs.json', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Catalog request failed (${response.status})`);
      const catalog = await response.json();
      if (!catalog || catalog.version !== 1 || !Array.isArray(catalog.jobs)) {
        throw new Error('The jobs catalog has an unsupported format.');
      }

      const jobs = catalog.jobs
        .filter((job) => job && typeof job.id === 'string' && typeof job.title === 'string' && isCurrent(job))
        .sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
      list.replaceChildren(...jobs.map(buildCard));
      count.textContent = `${jobs.length} ${jobs.length === 1 ? 'post' : 'posts'}`;
      status.textContent = jobs.length ? '' : 'No current listings are available right now.';

      const latest = jobs.map((job) => Date.parse(job.lastSeenAt || '')).filter(Number.isFinite).sort((a, b) => b - a)[0];
      updated.textContent = latest ? `Listings checked ${new Date(latest).toLocaleDateString()}` : 'No active listings yet';
    } catch (error) {
      status.className = 'status-message error';
      status.textContent = `Could not load posts: ${error.message}`;
      updated.textContent = 'Job feed unavailable';
    }
  }

  start();
})();
