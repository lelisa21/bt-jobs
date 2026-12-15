import classifierModule from '../classify/classifier.js';
const { CATEGORY_CUES } = classifierModule;
import opportunityNormalizerModule from '../jobs/opportunity-normalizer.js';
const { normalizeOpportunity } = opportunityNormalizerModule;
import job from './job.js';

const labels = {
  organisation: /^(?:organisation|organization|provider|organiser|organizer|company|host)\s*[:\-]\s*(.+)$/i,
  location: /^(?:location|venue|country|online|level|country\/level)\s*[:\-]\s*(.+)$/i,
  format: /^(?:format)\s*[:\-]\s*(.+)$/i,
  deadline: /^(?:deadline|application deadline|registration deadline|closing date)\s*[:\-]\s*(.+)$/i,
  start_date: /^(?:date|dates|event date|start date|starts|program dates)\s*[:\-]\s*(.+)$/i,
  end_date: /^(?:end date|event ends|ends|final date)\s*[:\-]\s*(.+)$/i,
  duration: /^(?:duration|length)\s*[:\-]\s*(.+)$/i,
  eligibility: /^(?:eligibility|eligible applicants|who can apply)\s*[:\-]\s*(.+)$/i,
  funding: /^(?:funding|funding & benefits|stipend(?:\s*\/\s*compensation)?|compensation|stipend\/cost|cost|prizes|prize)\s*[:\-]\s*(.+)$/i,
  overview: /^(?:overview|about|description|program overview)\s*[:\-]\s*(.+)$/i,
  requirements: /^(?:requirements|what you(?:'|’)ll learn|learning outcomes)\s*[:\-]\s*(.+)$/i,
  required_documents: /^(?:required documents|documents required)\s*[:\-]\s*(.+)$/i,
  team_size: /^(?:team size|team)\s*[:\-]\s*(.+)$/i,
  speakers_agenda: /^(?:speakers|agenda|speakers\/agenda)\s*[:\-]\s*(.+)$/i,
};

function extractGeneral(detail, category) {
  const lines = String(detail.text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const structured = detail.structuredData || {};
  const data = {
    title: String(structured.title || detail.title || '').trim(),
    category,
    organisation: structured.organisation || undefined,
    location: structured.location || undefined,
    format: structured.format || undefined,
    start_date: structured.start_date || undefined,
    end_date: structured.end_date || undefined,
    overview: structured.overview || undefined,
    funding: structured.funding || undefined,
  };
  for (const line of lines) {
    const learningMatch = line.match(/^what you(?:'|\u2019)ll learn\s*[:\-]\s*(.+)$/i);
    if (learningMatch) {
      data.what_youll_learn ||= learningMatch[1].trim();
      continue;
    }
    for (const [field, pattern] of Object.entries(labels)) {
      const match = line.match(pattern);
      if (match && !data[field]) data[field] = match[1].trim();
    }
  }
  if (!data.overview) data.overview = lines.filter((line) => line !== data.title).slice(0, 40).join('\n').slice(0, 3500);
  for (const field of ['deadline', 'start_date', 'end_date']) {
    const parsed = data[field] && Date.parse(data[field]);
    if (Number.isFinite(parsed)) data[`${field}_iso`] = new Date(parsed).toISOString().slice(0, 10);
  }
  if (data.provider && !data.organisation) data.organisation = data.provider;
  if (detail.candidates && detail.candidates.length) {
    const urlCandidate = detail.candidates.find((candidate) => /https?:\/\//i.test(candidate));
    const emailCandidate = detail.candidates.find((candidate) => /^email\s*->/i.test(candidate));
    const url = urlCandidate && urlCandidate.match(/https?:\/\/[^\s>]+/)?.[0];
    const email = emailCandidate && emailCandidate.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
    data.apply = { method: url ? 'online' : email ? 'email' : 'source', url: url || '', emails: email ? [email] : [], resolved_from: url ? 'structured-or-anchor' : email ? 'email' : 'source' };
  } else data.apply = { method: 'source', url: '', emails: [], resolved_from: 'source' };
  if ((!data.apply.url || data.apply.resolved_from === 'source') && structured.applicationUrl) {
    data.apply = { ...data.apply, method: 'online', url: structured.applicationUrl, resolved_from: 'structured-data' };
  }
  data.extra_sections = [];
  return normalizeOpportunity(category, data);
}

const plugins = Object.fromEntries(Object.keys(CATEGORY_CUES).map((category) => [category, category === 'job' ? job : {
  category,
  detect: (classification) => classification.category === category ? classification.relevance_score : 0,
  extract: (detail) => extractGeneral(detail, category),
  validate: (data) => validateCategory(category, data),
}]));

function validateCategory(category, data) {
  data ||= {};
  const errors = [];
  if (!data || !data.title) errors.push('MISSING_TITLE');
  if (category !== 'job' && !(data && data.overview)) errors.push('MISSING_OVERVIEW');
  if (category === 'internship' && !(data.duration || data.eligibility)) errors.push('MISSING_DURATION_OR_ELIGIBILITY');
  if (category === 'scholarship' && !(data.provider || data.organisation)) errors.push('MISSING_PROVIDER');
  if (category === 'scholarship' && !(data.deadline || data.funding || data.eligibility)) errors.push('MISSING_AWARD_DETAILS');
  if (category === 'hackathon' && !(data.start_date || data.deadline || data.team_size)) errors.push('MISSING_EVENT_DETAILS');
  if (category === 'event' && !(data.start_date || data.location)) errors.push('MISSING_EVENT_DATE_OR_VENUE');
  if (category === 'opensource' && !(data.organisation || data.provider)) errors.push('MISSING_ORGANISATION');
  return { ok: errors.length === 0, errors };
}

function getExtractor(category) { return plugins[category] || null; }

export default { plugins, getExtractor, extractGeneral, validateCategory };
