const crypto = require('crypto');

const text = (value) => typeof value === 'string' && value.trim() ? value.trim() : null;
const list = (value) => Array.isArray(value) ? value.map(text).filter(Boolean) : [];
function createJobRecord(job, detail, now = new Date().toISOString()) {
  const title = text(job.title);
  const company = text(job.company);
  const sourceUrl = text(detail.url);
  if (!title) throw new Error('Cannot save a job without a title');
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) throw new Error('Cannot save a job without a valid source URL');

  const normalizedTitle = title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const normalizedCompany = String(company || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const identity = normalizedTitle ? `${normalizedTitle}|${normalizedCompany}` : sourceUrl;
  const id = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 24);
  const apply = job.apply || {};

  return {
    id,
    title,
    company,
    location: text(job.location),
    jobType: text(job.job_type),
    workArrangement: text(job.work_arrangement),
    qualification: text(job.qualification),
    experience: text(job.experience),
    vacancies: text(job.vacancies),
    salaryBenefits: text(job.salary_benefits),
    deadline: text(job.deadline),
    deadlineIso: /^\d{4}-\d{2}-\d{2}$/.test(job.deadline_iso || '') ? job.deadline_iso : null,
    publishedAt: /^\d{4}-\d{2}-\d{2}$/.test(job.posted_at || '') ? job.posted_at : null,
    overview: text(job.overview),
    applicationLocation: text(job.application_location),
    responsibilities: list(job.responsibilities),
    requirements: list(job.requirements),
    extraSections: (Array.isArray(job.extra_sections) ? job.extra_sections : [])
      .map((section) => ({ heading: text(section && section.heading), items: list(section && section.items) }))
      .filter((section) => section.heading && section.items.length),
    apply: {
      method: text(apply.method) || 'platform_only',
      emails: list(apply.emails),
      phones: list(apply.phones),
      url: text(apply.url),
      instructions: text(apply.instructions),
      emailSubject: text(apply.email_subject),
      resolvedFrom: text(apply.resolved_from),
    },
    hashtags: list(job.hashtags),
    sources: [{ name: text(detail.source) || 'Unknown source', url: sourceUrl }],
    firstSeenAt: now,
    lastSeenAt: now,
    updatedAt: now,
  };
}

module.exports = { createJobRecord };
