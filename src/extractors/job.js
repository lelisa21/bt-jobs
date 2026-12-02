const { extractRuleBasedJob } = require('../jobs/rule-based-extractor');

module.exports = {
  category: 'job',
  detect: (classification) => classification.category === 'job' ? classification.relevance_score : 0,
  extract: (detail) => extractRuleBasedJob(detail),
  validate: (data) => ({ ok: Boolean(data && data.title), errors: data && data.title ? [] : ['MISSING_TITLE'] }),
};
