import 'dotenv/config';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import dedupeModule from '../src/jobs/dedupe.js';
const { canonicalizeUrl, createJobDedupeKey } = dedupeModule;

function normalized(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function legacyCanonicalKey(title, company) {
  const legacy = `${normalized(title)}|${normalized(company)}`;
  return `c:${crypto.createHash('sha1').update(legacy).digest('hex').slice(0, 16)}`;
}

function oldStatus(status) {
  if (status === 'channel-posting') return 'publishing';
  if (['posted', 'channel-posted-dm-pending'].includes(status)) return 'published';
  if (['rule-rejected', 'rejected', 'skip-prefilter'].includes(status)) return 'rejected';
  if (status === 'expired') return 'expired';
  if (status === 'duplicate') return 'duplicate';
  return 'discovered';
}

function jobOpportunity(row, seenByCanonical) {
  const source = (row.sources || []).find((item) => item && item.url) || {};
  const sourceUrl = source.url;
  if (!sourceUrl) return null;
  const canonicalUrl = canonicalizeUrl(sourceUrl);
  if (!canonicalUrl) return null;
  const data = {
    title: row.title,
    company: row.company,
    location: row.location,
    job_type: row.job_type,
    qualification: row.qualification,
    experience: row.experience,
    vacancies: row.vacancies,
    deadline: row.deadline,
    deadline_iso: row.deadline_iso,
    posted_at: row.published_at,
    overview: row.overview,
    responsibilities: row.responsibilities || [],
    requirements: row.requirements || [],
    extra_sections: row.extra_sections || [],
  };
  const publishedAt = row.published_at || row.first_seen_at;
  const dedupeKey = createJobDedupeKey({
    title: row.title,
    company: row.company,
    location: row.location,
    applyUrl: row.apply && row.apply.url,
    sourceUrl: canonicalUrl,
    publishedAt,
    now: new Date(row.first_seen_at || Date.now()),
  });
  const old = seenByCanonical.get(legacyCanonicalKey(row.title, row.company));
  return {
    category: 'job',
    source_url: sourceUrl,
    canonical_url: canonicalUrl,
    dedupe_key: dedupeKey,
    status: old ? oldStatus(old.status) : 'discovered',
    reject_reason: old && old.metadata && old.metadata.reason || null,
    reject_code: old && ['rule-rejected', 'rejected', 'skip-prefilter'].includes(old.status) ? 'NOT_TECH' : null,
    extraction_method: 'rules',
    data,
    apply: row.apply || {},
    deadline: row.deadline_iso || null,
    published_at_source: row.published_at ? new Date(row.published_at).toISOString() : null,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    updated_at: row.updated_at,
  };
}

function seenOpportunity(row) {
  const sourceUrl = row.source_url;
  const canonicalUrl = canonicalizeUrl(sourceUrl);
  if (!canonicalUrl || !row.title) return null;
  const metadata = row.metadata || {};
  const publishedAt = row.published_at || metadata.publishedAt || row.updated_at;
  const apply = metadata.apply || {};
  const dedupeKey = createJobDedupeKey({
    title: row.title,
    company: metadata.company,
    location: metadata.location,
    applyUrl: apply.url,
    sourceUrl: canonicalUrl,
    publishedAt,
    now: new Date(row.updated_at || Date.now()),
  });
  return {
    category: 'job',
    source_url: sourceUrl,
    canonical_url: canonicalUrl,
    dedupe_key: dedupeKey,
    status: oldStatus(row.status),
    reject_reason: metadata.reason || null,
    reject_code: ['rule-rejected', 'rejected', 'skip-prefilter'].includes(row.status) ? 'NOT_TECH' : null,
    extraction_method: 'rules',
    data: metadata,
    apply,
    published_at_source: publishedAt && Number.isFinite(Date.parse(publishedAt)) ? new Date(publishedAt).toISOString() : null,
    first_seen_at: row.updated_at,
    last_seen_at: row.updated_at,
    updated_at: row.updated_at,
  };
}

async function readAll(client, table, columns) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await client.from(table).select(columns).range(offset, offset + 499);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 500) return rows;
  }
}

async function migrate() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and a server-only Supabase key are required');
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const [jobs, seen] = await Promise.all([
    readAll(client, 'jobs', '*'),
    readAll(client, 'seen_listings', 'key,status,title,source_url,published_at,metadata,updated_at'),
  ]);
  const seenByCanonical = new Map(seen.filter((row) => row.key && row.key.startsWith('c:')).map((row) => [row.key, row]));
  const opportunities = new Map();
  for (const row of jobs) {
    const opportunity = jobOpportunity(row, seenByCanonical);
    if (opportunity) opportunities.set(opportunity.canonical_url, opportunity);
  }
  for (const row of seen) {
    if (!row.key || !row.key.startsWith('u:')) continue;
    const opportunity = seenOpportunity(row);
    if (opportunity && !opportunities.has(opportunity.canonical_url)) opportunities.set(opportunity.canonical_url, opportunity);
  }

  let inserted = 0;
  let skipped = 0;
  for (const opportunity of opportunities.values()) {
    const { data: existing, error: lookupError } = await client.from('opportunities')
      .select('id').eq('dedupe_key', opportunity.dedupe_key).limit(1);
    if (lookupError) throw lookupError;
    if (existing && existing.length) { skipped++; continue; }
    const { error } = await client.from('opportunities').insert(opportunity);
    if (error && error.code === '23505') { skipped++; continue; }
    if (error) throw error;
    inserted++;
  }
  process.stdout.write(`Opportunity migration complete: inserted=${inserted}, already_present=${skipped}\n`);
}

migrate().catch((error) => {
  process.stderr.write(`Opportunity migration failed: ${error.message}\n`);
  process.exitCode = 1;
});
