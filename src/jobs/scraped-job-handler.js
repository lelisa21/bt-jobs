import jobStructureModule from '../integrations/job-structure.js';
const {
  getAIStructuredFields,
  localStructuredFallback,
  parseStructuredFields,
  preCleanRawText,
} = jobStructureModule;

const TITLE_HASHTAG_RULES = [
  [/\bmobile(?:\s+app)?\b/i, 'MobileDevelopment'],
  [/\bnode(?:\.js|js)\b/i, 'NodeJS'],
  [/\bjavascript\b/i, 'JavaScript'],
  [/\btypescript\b/i, 'TypeScript'],
  [/\breact(?:\.js)?\b/i, 'ReactJS'],
  [/\bpython\b/i, 'Python'],
  [/\bjava\b/i, 'Java'],
  [/\bandroid\b/i, 'Android'],
  [/\bios\b/i, 'iOS'],
  [/\bcloud\b/i, 'CloudComputing'],
  [/\bdevops\b/i, 'DevOps'],
  [/\bdata\b/i, 'DataEngineering'],
  [/\bcyber(?:security)?\b/i, 'CyberSecurity'],
  [/\bfront[- ]?end\b/i, 'FrontendDevelopment'],
  [/\bback[- ]?end\b/i, 'BackendDevelopment'],
];

function titleHashtags(title) {
  const text = String(title || '');
  return TITLE_HASHTAG_RULES
    .filter(([pattern]) => pattern.test(text))
    .slice(0, 2)
    .map(([, tag]) => tag);
}

async function handleScrapedJob(scrapedJob, options = {}) {
  const cleanedDescription = preCleanRawText(scrapedJob.description || scrapedJob.overview || scrapedJob.text);
  const job = {
    title: scrapedJob.title,
    company: scrapedJob.company || scrapedJob.organisation || scrapedJob.provider,
    description: cleanedDescription,
  };
  const getFields = options.getAIStructuredFields || getAIStructuredFields;
  const fieldsJson = await getFields(job, options);
  const fields = parseStructuredFields(fieldsJson) || localStructuredFallback(job);
  const hashtags = Array.isArray(scrapedJob.hashtags) ? scrapedJob.hashtags : [];

  return {
    ...scrapedJob,
    overview: fields.jobOverview || scrapedJob.overview || '',
    responsibilities: fields.responsibilities.length
      ? fields.responsibilities
      : scrapedJob.responsibilities || [],
    requirements: fields.requirements.length
      ? fields.requirements
      : scrapedJob.requirements || [],
    hashtags: [...new Set([...hashtags, ...titleHashtags(scrapedJob.title)])],
  };
}

export default { handleScrapedJob, titleHashtags };
