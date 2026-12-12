const CATEGORY_CUES = {
  internship: ['internship', 'intern', 'bootcamp', 'training program', 'trainee', 'fellowship program'],
  scholarship: ['scholarship', 'fellowship', 'grant', 'tuition', 'funding opportunity'],
  hackathon: ['hackathon', 'coding challenge', 'programming contest', 'competition', 'prize challenge'],
  event: ['conference', 'workshop', 'meetup', 'webinar', 'summit', 'call for speakers', 'register for'],
  opensource: ['open source', 'open-source', 'google summer of code', 'gsoc', 'outreachy', 'maintainer program'],
  job: ['job', 'vacancy', 'position', 'developer', 'engineer', 'analyst', 'administrator', 'designer', 'technician'],
};

const TECH_TERMS = [
  'software', 'developer', 'programmer', 'web development', 'frontend', 'backend', 'full stack',
  'data science', 'data analyst', 'data engineer', 'machine learning', 'artificial intelligence', 'cybersecurity',
  'network', 'devops', 'cloud', 'database', 'information technology', 'ict', 'programming',
  'technology', 'computer science', 'open source', 'google summer of code', 'outreachy', 'hackathon',
  'gsoc', 'python', 'javascript', 'java', 'react', 'node.js', 'linux', 'quality assurance', 'it project', 'ai',
  'technical support', 'help desk', 'network administrator', 'systems administrator', 'it support', 'hardware',
];
const NON_TECH_TERMS = ['accountant', 'accounting', 'sales representative', 'marketing officer', 'driver', 'nurse', 'civil engineer', 'mechanical engineer', 'teacher', 'tender'];
const norm = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ');

function keywordConfig(settings = {}) {
  return settings.classification_keywords && typeof settings.classification_keywords === 'object'
    ? settings.classification_keywords
    : settings && typeof settings === 'object' ? settings : {};
}

function scoreTerm(termValue, title, body, weight = 1) {
  const spec = typeof termValue === 'object' && termValue ? termValue : { term: termValue };
  const term = String(spec.term || '');
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\b${escaped}\\b`, 'i');
  const termWeight = (Number(spec.weight) || Math.abs(weight)) * (weight < 0 ? -1 : 1);
  return (pattern.test(title) ? termWeight * (Number(spec.title_weight) || 3) : 0) +
    (pattern.test(body) ? termWeight * (Number(spec.body_weight) || 1) : 0);
}

function classifyOpportunity(titleValue, bodyValue, settings = {}, sourceThreshold = null) {
  const title = norm(titleValue);
  const body = norm(bodyValue);
  const config = keywordConfig(settings);
  const techTerms = Array.isArray(config.positive) ? config.positive : TECH_TERMS;
  const negativeTerms = Array.isArray(config.negative) ? config.negative : NON_TECH_TERMS;
  const techHits = techTerms.map((term) => ({ term, score: scoreTerm(term, title, body, 1) })).filter((hit) => hit.score > 0);
  const negativeHits = negativeTerms.filter((term) => scoreTerm(term, title, body, -1) < 0);
  const categoryScores = Object.fromEntries(Object.entries(CATEGORY_CUES).map(([category, defaults]) => {
    const terms = Array.isArray(config.categories && config.categories[category])
      ? config.categories[category]
      : defaults;
    const score = terms.reduce((sum, term) => sum + scoreTerm(term, title, body, 2), 0);
    return [category, score];
  }));

  let category = Object.keys(categoryScores).sort((a, b) => categoryScores[b] - categoryScores[a])[0];
  const bestCategoryScore = categoryScores[category] || 0;
  const techScore = techHits.reduce((sum, hit) => sum + scoreTerm(hit.term, title, body, 1), 0);
  if (bestCategoryScore < 6 && techScore >= 3) category = 'job';
  const negativeScore = negativeHits.length * 3;
  const relevanceScore = Math.max(0, Math.min(100, techScore * 8 + bestCategoryScore * 6 - negativeScore * 5));
  const threshold = Number(sourceThreshold ?? config.threshold ?? 8);
  const techRelevant = category === 'job' ? techScore >= 3 : techScore > 0;
  const accepted = techRelevant && relevanceScore >= threshold;
  if (!accepted) category = null;
  const reasons = [
    ...techHits.map(({ term }) => `positive:${typeof term === 'object' ? term.term : term}`),
    ...negativeHits.map((term) => `negative:${typeof term === 'object' ? term.term : term}`),
    ...(bestCategoryScore ? [`category:${Object.entries(categoryScores).sort((a, b) => b[1] - a[1])[0][0]}`] : techScore >= 3 ? ['category:job'] : []),
  ];
  return { category, relevance_score: relevanceScore, reasons, accepted, category_scores: categoryScores };
}

module.exports = { CATEGORY_CUES, classifyOpportunity };
