import ruleBasedExtractorModule from '../jobs/rule-based-extractor.js';
const { extractRuleBasedJob } = ruleBasedExtractorModule;

export default {
  category: 'job',
  detect: (classification) => classification.category === 'job' ? classification.relevance_score : 0,
  extract: (detail) => extractRuleBasedJob(detail),
  validate: (data) => ({ ok: Boolean(data && data.title), errors: data && data.title ? [] : ['MISSING_TITLE'] }),
};
