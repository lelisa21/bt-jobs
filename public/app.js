(() => {
  const PAGE_SIZE = 18;
  const MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;
  const $ = (selector) => document.querySelector(selector);
  const elements = {
    query: $('#query'),
    location: $('#location'),
    type: $('#job-type'),
    clear: $('#clear-filters'),
    list: $('#job-list'),
    status: $('#status'),
    count: $('#result-count'),
    updated: $('#catalog-updated'),
    pagination: $('#pagination'),
    previous: $('#previous-page'),
    next: $('#next-page'),
    pageLabel: $('#page-label'),
    dialog: $('#job-dialog'),
  };
  let jobs = [];
  let page = 1;

  function safeHttpUrl(value) {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
    } catch {
      return null;
    }
  }

  function directApplicationUrl(value, listingUrl) {
    const url = safeHttpUrl(value);
    if (!url) return null;
    const parsed = new URL(url);
    const pathname = parsed.pathname.toLowerCase();
    if (/(?:^|\/)(?:career-guide|career-advice|help|faq|login|log-in|signin|sign-in|signup|sign-up|register)(?:\/|$)/i.test(pathname)) return null;
    if (/(?:^|\/)(?:me|my|account|user)\/(?:applications?|profile)(?:\/|$)/i.test(pathname)) return null;
    const listing = safeHttpUrl(listingUrl);
    if (listing) {
      const source = new URL(listing);
      const clean = (candidate) => {
        candidate.hash = '';
        return candidate.href.replace(/\/$/, '');
      };
      if (clean(new URL(url)) === clean(source)) return null;
    }
    const formHost = /(?:^|\.)(?:forms\.gle|docs\.google\.com|forms\.office\.com|typeform\.com|jotform\.com)$/i.test(parsed.hostname);
    const jobQuery = [...parsed.searchParams.keys()].some((key) => /^(?:job|jobid|job_id|listing|listingid|vacancy|vacancyid|position|positionid|application|applicationid|id)$/i.test(key));
    const segments = pathname.split('/').filter(Boolean);
    const applicationIndex = segments.findIndex((segment) => /^(?:job[-_]?application|application[-_]?form|apply[-_]?now)$/.test(segment));
    const applyIndex = segments.findIndex((segment) => segment === 'apply');
    const specificPath = (applicationIndex >= 0 && segments.length > applicationIndex + 1) ||
      (applyIndex >= 0 && (segments.length > applyIndex + 1 ||
        (applyIndex >= 2 && /^(?:jobs?|vacancies|positions)$/.test(segments[applyIndex - 2]))));
    return formHost || jobQuery || specificPath ? url : null;
  }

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

  function addMeta(container, value) {
    if (value) container.append(element('span', '', value));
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
    titleLink.href = `?job=${encodeURIComponent(job.id)}`;
    titleLink.dataset.jobId = job.id;
    title.append(titleLink);
    heading.append(title);
    top.append(heading);
    if (job.jobType) top.append(element('span', 'job-type', job.jobType));
    card.append(top);

    const meta = element('div', 'job-meta');
    addMeta(meta, job.location);
    addMeta(meta, job.workArrangement);
    addMeta(meta, job.experience);
    addMeta(meta, job.qualification);
    if (meta.childElementCount) card.append(meta);

    if (job.overview) card.append(element('p', 'job-overview', job.overview));

    const bottom = element('div', 'job-card-bottom');
    bottom.append(element('span', 'deadline', job.deadline ? `Deadline: ${job.deadline}` : ''));
    const details = element('a', 'details-link', 'View details →');
    details.href = `?job=${encodeURIComponent(job.id)}`;
    details.dataset.jobId = job.id;
    bottom.append(details);
    card.append(bottom);
    return card;
  }

  function fillList(target, values) {
    target.replaceChildren();
    for (const value of values || []) target.append(element('li', '', value));
    target.closest('.detail-section').hidden = !values || values.length === 0;
  }

  function showDetail(job, updateAddress = true) {
    $('#detail-title').textContent = job.title;
    $('#detail-company').textContent = job.company || 'Company not listed';
    const meta = [job.location, job.jobType, job.experience].filter(Boolean).join(' · ');
    $('#detail-meta').textContent = meta;

    const overviewSection = $('#overview-section');
    overviewSection.hidden = !job.overview;
    $('#detail-overview').textContent = job.overview || '';
    const facts = [
      ['Location', job.location],
      ['Employment type', job.jobType],
      ['Work arrangement', job.workArrangement],
      ['Qualification', job.qualification],
      ['Experience', job.experience],
      ['Vacancies', job.vacancies],
      ['Salary & benefits', job.salaryBenefits],
      ['Application deadline', job.deadline],
      ['Published', job.publishedAt],
      ['Application location', job.applicationLocation],
      ['Application method', job.apply && job.apply.method],
    ].filter(([, value]) => value !== null && value !== undefined && String(value).trim());
    const factsList = $('#job-facts');
    factsList.replaceChildren();
    for (const [label, value] of facts) {
      factsList.append(
        element('dt', '', label),
        element('dd', '', value)
      );
    }
    $('#job-facts-section').hidden = facts.length === 0;
    fillList($('#detail-responsibilities'), job.responsibilities);
    fillList($('#detail-requirements'), job.requirements);

    const extra = $('#extra-sections');
    extra.replaceChildren();
    for (const section of job.extraSections || []) {
      if (!section.heading || !Array.isArray(section.items) || !section.items.length) continue;
      const heading = element('h3', '', section.heading);
      const list = element('ul');
      for (const item of section.items) list.append(element('li', '', item));
      extra.append(heading, list);
    }
    extra.hidden = extra.childElementCount === 0;

    const apply = job.apply || {};
    $('#apply-instructions').textContent = apply.instructions ||
      'No application instructions were extracted. Review the original listing before applying.';
    const contacts = $('#apply-contacts');
    contacts.replaceChildren();
    for (const email of apply.emails || []) {
      const link = element('a', '', `Email ${email}`);
      link.href = `mailto:${encodeURIComponent(email)}`;
      contacts.append(link);
    }
    for (const phone of apply.phones || []) {
      const link = element('a', '', `Call ${phone}`);
      link.href = `tel:${phone.replace(/[^\d+]/g, '')}`;
      contacts.append(link);
    }
    const applyLink = $('#apply-link');
    const sourceUrl = job.sources && job.sources[0] && job.sources[0].url;
    const directApplyUrl = directApplicationUrl(apply.url, sourceUrl);
    const applyUrl = directApplyUrl || safeHttpUrl(sourceUrl);
    applyLink.hidden = !applyUrl;
    if (applyUrl) {
      applyLink.href = applyUrl;
      applyLink.textContent = directApplyUrl ? 'Apply now' : 'View job details and application instructions';
    }

    const sourceList = $('#source-links');
    sourceList.replaceChildren();
    for (const source of job.sources || []) {
      const href = safeHttpUrl(source.url);
      if (!href) continue;
      const item = element('li');
      const link = element('a', '', `View on ${source.name || 'source site'}`);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      item.append(link);
      sourceList.append(item);
    }
    const tags = $('#job-tags');
    tags.replaceChildren();
    for (const value of job.hashtags || []) {
      tags.append(element('span', 'job-tag', `#${String(value).replace(/^#/, '')}`));
    }
    $('#job-tags-section').hidden = tags.childElementCount === 0;

    if (!elements.dialog.open) elements.dialog.showModal();
    if (updateAddress) {
      const url = new URL(window.location.href);
      url.searchParams.set('job', job.id);
      window.history.pushState({ job: job.id }, '', url);
    }
  }

  function currentMatches() {
    const query = elements.query.value.trim().toLocaleLowerCase();
    const location = elements.location.value.trim().toLocaleLowerCase();
    const type = elements.type.value;
    return jobs.filter((job) => {
      const text = [
        job.title, job.company, job.location, job.jobType, job.workArrangement,
        job.qualification, job.experience, job.vacancies, job.salaryBenefits,
        job.overview, job.applicationLocation,
        ...(job.requirements || []), ...(job.responsibilities || []),
        ...(job.extraSections || []).flatMap((section) => [section.heading, ...(section.items || [])]),
      ].filter(Boolean).join(' ').toLocaleLowerCase();
      return (!query || text.includes(query)) &&
        (!location || String(job.location || '').toLocaleLowerCase().includes(location)) &&
        (!type || job.jobType === type);
    });
  }

  function render() {
    const matches = currentMatches();
    const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    page = Math.min(page, pages);
    const start = (page - 1) * PAGE_SIZE;
    elements.list.replaceChildren(...matches.slice(start, start + PAGE_SIZE).map(buildCard));
    elements.count.textContent = `${matches.length} ${matches.length === 1 ? 'listing' : 'listings'}`;
    elements.status.textContent = matches.length ? '' : 'No matching jobs. Try changing or clearing your filters.';
    elements.pagination.hidden = matches.length <= PAGE_SIZE;
    elements.previous.disabled = page <= 1;
    elements.next.disabled = page >= pages;
    elements.pageLabel.textContent = `Page ${page} of ${pages}`;
  }

  function updateTypeOptions() {
    const types = [...new Set(jobs.map((job) => job.jobType).filter(Boolean))].sort();
    for (const type of types) elements.type.append(element('option', '', type));
  }

  function syncDialogFromAddress() {
    const id = new URLSearchParams(window.location.search).get('job');
    const job = id && jobs.find((entry) => entry.id === id);
    if (job) showDetail(job, false);
    else if (elements.dialog.open) elements.dialog.close();
  }

  async function start() {
    try {
      const response = await fetch('./data/jobs.json', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Catalog request failed (${response.status})`);
      const catalog = await response.json();
      if (!catalog || catalog.version !== 1 || !Array.isArray(catalog.jobs)) {
        throw new Error('The jobs catalog has an unsupported format.');
      }
      jobs = catalog.jobs
        .filter((job) => job && typeof job.id === 'string' && typeof job.title === 'string' && isCurrent(job))
        .sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
      updateTypeOptions();
      const latest = jobs.map((job) => Date.parse(job.lastSeenAt || '')).filter(Number.isFinite).sort((a, b) => b - a)[0];
      elements.updated.textContent = latest ? `Listings checked ${new Date(latest).toLocaleDateString()}` : 'No active listings yet';
      render();
      syncDialogFromAddress();
    } catch (error) {
      elements.status.className = 'status-message error';
      elements.status.textContent = `Could not load jobs: ${error.message}`;
      elements.updated.textContent = 'Jobs catalog unavailable';
    }
  }

  for (const input of [elements.query, elements.location]) {
    input.addEventListener('input', () => { page = 1; render(); });
  }
  elements.type.addEventListener('change', () => { page = 1; render(); });
  elements.clear.addEventListener('click', () => {
    elements.query.value = '';
    elements.location.value = '';
    elements.type.value = '';
    page = 1;
    render();
    elements.query.focus();
  });
  elements.previous.addEventListener('click', () => { page--; render(); });
  elements.next.addEventListener('click', () => { page++; render(); });
  elements.list.addEventListener('click', (event) => {
    const link = event.target.closest('a[data-job-id]');
    if (!link) return;
    event.preventDefault();
    const job = jobs.find((entry) => entry.id === link.dataset.jobId);
    if (job) showDetail(job);
  });
  $('#close-dialog').addEventListener('click', () => elements.dialog.close());
  elements.dialog.addEventListener('click', (event) => {
    if (event.target === elements.dialog) elements.dialog.close();
  });
  window.addEventListener('popstate', syncDialogFromAddress);
  elements.dialog.addEventListener('close', () => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('job')) return;
    url.searchParams.delete('job');
    window.history.replaceState({}, '', url);
  });

  start();
})();
