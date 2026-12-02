const fs = require('fs');
const path = require('path');
const cfg = require('../config');
const { getSupabaseClient, requireNoError } = require('../integrations/supabase');

const COLUMNS = [
  'id', 'title', 'company', 'location', 'job_type', 'work_arrangement', 'qualification', 'experience',
  'vacancies', 'salary_benefits', 'deadline', 'deadline_iso', 'published_at', 'overview', 'application_location',
  'responsibilities', 'requirements', 'extra_sections', 'apply', 'hashtags', 'sources',
  'first_seen_at', 'last_seen_at', 'updated_at',
].join(',');

function mergeSources(existing = [], incoming = []) {
  const byUrl = new Map();
  for (const source of [...(existing || []), ...(incoming || [])]) {
    if (source && typeof source.url === 'string' && /^https?:\/\//i.test(source.url)) {
      byUrl.set(source.url, {
        name: typeof source.name === 'string' ? source.name : 'Unknown source',
        url: source.url,
      });
    }
  }
  return [...byUrl.values()];
}

function toRow(record, existing) {
  const now = new Date().toISOString();
  return {
    id: record.id,
    title: record.title,
    company: record.company || null,
    location: record.location || null,
    job_type: record.jobType || null,
    work_arrangement: record.workArrangement || null,
    qualification: record.qualification || null,
    experience: record.experience || null,
    vacancies: record.vacancies || null,
    salary_benefits: record.salaryBenefits || null,
    deadline: record.deadline || null,
    deadline_iso: record.deadlineIso || null,
    published_at: record.publishedAt || null,
    overview: record.overview || null,
    application_location: record.applicationLocation || null,
    responsibilities: record.responsibilities || [],
    requirements: record.requirements || [],
    extra_sections: record.extraSections || [],
    apply: record.apply || {},
    hashtags: record.hashtags || [],
    sources: mergeSources(existing && existing.sources, record.sources),
    first_seen_at: existing ? existing.first_seen_at : record.firstSeenAt || now,
    last_seen_at: record.lastSeenAt || now,
    updated_at: now,
  };
}

function fromRow(row) {
  return {
    id: row.id,
    title: row.title,
    company: row.company,
    location: row.location,
    jobType: row.job_type,
    workArrangement: row.work_arrangement,
    qualification: row.qualification,
    experience: row.experience,
    vacancies: row.vacancies,
    salaryBenefits: row.salary_benefits,
    deadline: row.deadline,
    deadlineIso: row.deadline_iso,
    publishedAt: row.published_at,
    overview: row.overview,
    applicationLocation: row.application_location,
    responsibilities: row.responsibilities || [],
    requirements: row.requirements || [],
    extraSections: row.extra_sections || [],
    apply: row.apply || {},
    hashtags: row.hashtags || [],
    sources: row.sources || [],
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    updatedAt: row.updated_at,
  };
}

async function writePublicSnapshot() {
  const data = await fetchAllRows('public job catalog export');

  fs.mkdirSync(path.dirname(cfg.catalogFile), { recursive: true });
  const temporary = `${cfg.catalogFile}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({
    version: 1,
    jobs: (data || []).map(fromRow),
  }, null, 2) + '\n');
  fs.renameSync(temporary, cfg.catalogFile);
}

async function fetchAllRows(operation) {
  const client = getSupabaseClient();
  const rows = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client
      .from('jobs')
      .select(COLUMNS)
      .order('last_seen_at', { ascending: false })
      .range(offset, offset + pageSize - 1);
    requireNoError(error, operation);
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

async function upsert(record) {
  const client = getSupabaseClient();
  const { data: existing, error: lookupError } = await client
    .from('jobs')
    .select('id,sources,first_seen_at')
    .eq('id', record.id)
    .maybeSingle();
  requireNoError(lookupError, 'job catalog lookup');

  const row = toRow(record, existing);
  const { error } = await client.from('jobs').upsert(row, { onConflict: 'id' });
  requireNoError(error, 'job catalog save');
  await writePublicSnapshot();
  return { created: !existing, job: fromRow(row) };
}

async function list() {
  return (await fetchAllRows('job catalog read')).map(fromRow);
}

async function findById(id) {
  const { data, error } = await getSupabaseClient()
    .from('jobs')
    .select(COLUMNS)
    .eq('id', id)
    .maybeSingle();
  requireNoError(error, 'job catalog lookup');
  return data ? fromRow(data) : null;
}

module.exports = { upsert, list, findById };
