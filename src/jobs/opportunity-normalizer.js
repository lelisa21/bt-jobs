const GENERIC_TITLES = /^(?:job|internship|opportunity|program|programme|vacancy|position)$/i;

const clean = (value) => String(value || '')
  .replace(/\r\n?/g, '\n')
  .split('\n')
  .map((line) => line.replace(/[\t ]+/g, ' ').trim())
  .filter(Boolean)
  .join('\n')
  .trim();

const bullet = (line) => line.replace(/^\s*[-*•]\s*/, '').trim();

function normalizeInternship(data) {
  const result = { ...data };
  const lines = clean(data.overview).split('\n');
  const sections = { overview: [], responsibilities: [], requirements: [], what_youll_learn: [], how_to_apply: [] };
  const headingMap = new Map([
    ['role overview', 'overview'], ['overview', 'overview'], ['job overview', 'overview'],
    ['key responsibilities', 'responsibilities'], ['responsibilities', 'responsibilities'],
    ['requirements', 'requirements'], ['qualifications & skills', 'requirements'],
    ['qualifications and skills', 'requirements'], ['what you\'ll learn', 'what_youll_learn'],
    ['what you’ll learn', 'what_youll_learn'], ['learning outcomes', 'what_youll_learn'],
    ['how to apply', 'how_to_apply'], ['application process', 'how_to_apply'],
  ]);
  let current = null;

  for (const rawLine of lines) {
    const line = bullet(rawLine);
    const titleMatch = line.match(/^title\s*:\s*(.+)$/i);
    if (titleMatch && (!result.title || GENERIC_TITLES.test(result.title))) {
      result.title = titleMatch[1].trim();
      continue;
    }
    const fieldMatch = line.match(/^(location|duration|stipend(?:\s*\/\s*compensation)?|compensation|dead\s*line|application deadline)\s*:\s*(.+)$/i);
    if (fieldMatch) {
      const key = fieldMatch[1].toLowerCase();
      const value = fieldMatch[2].replace(/^[\s:–—-]+/, '').trim();
      if (key === 'location') result.location ||= value;
      else if (key === 'duration') result.duration ||= value;
      else if (key.startsWith('stipend') || key === 'compensation') result.funding ||= value;
      else result.deadline ||= value;
      continue;
    }
    const heading = line.replace(/:$/, '').toLowerCase();
    if (/^(?:about the role|about this role)$/.test(heading)) {
      current = null;
      continue;
    }
    if (headingMap.has(heading)) {
      current = headingMap.get(heading);
      continue;
    }
    if (/^(?:internship|intern|program|programme)$/i.test(line)) continue;
    if (current) sections[current].push(line);
  }

  if (sections.overview.length) result.overview = sections.overview.join(' ');
  else result.overview = clean(data.overview);
  if (sections.responsibilities.length) result.responsibilities = sections.responsibilities;
  if (sections.requirements.length) result.requirements = sections.requirements;
  if (sections.what_youll_learn.length) result.what_youll_learn = sections.what_youll_learn;
  if (sections.how_to_apply.length && result.apply) {
    result.apply = { ...result.apply, instructions: sections.how_to_apply.join(' ') };
  }
  return result;
}

const INLINE_JOB_HEADINGS = [
  'Required Technical Skills', 'Frontend Engineering', 'Backend Engineering',
  'Database & System Engineering', 'Database and System Engineering',
  'What We Expect', 'Application Requirements', 'Important Notice',
];

function normalizeJobOverview(data) {
  const result = { ...data };
  let overview = clean(data.overview);
  const skillsStart = overview.search(/\bRequired Technical Skills\b/i);
  if (skillsStart >= 0) {
    const opening = overview.slice(0, skillsStart).trim();
    let technicalSections = overview.slice(skillsStart).replace(/^Required Technical Skills\s*/i, '');
    for (const heading of INLINE_JOB_HEADINGS.slice(1)) {
      const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      technicalSections = technicalSections.replace(new RegExp(`\\s+(?=${escaped}\\b)`, 'ig'), '\n');
    }
    overview = [opening, technicalSections].filter(Boolean).join('\n');
  }
  const lines = overview.split('\n');
  const extraSections = [...(Array.isArray(data.extra_sections) ? data.extra_sections : [])];
  const opening = [];
  let current = null;
  const knownHeadings = new Map([
    ['required technical skills', 'Technical Skills'],
    ['frontend engineering', 'Frontend Engineering'],
    ['backend engineering', 'Backend Engineering'],
    ['database & system engineering', 'Database & System Engineering'],
    ['database and system engineering', 'Database & System Engineering'],
    ['what we expect', 'What We Expect'],
    ['application requirements', 'Application Requirements'],
    ['important notice', 'Important Notice'],
  ]);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const heading = line.replace(/:$/, '').toLowerCase();
    if (knownHeadings.has(heading)) {
      current = { heading: knownHeadings.get(heading), items: [] };
      extraSections.push(current);
      continue;
    }
    const inlineHeading = [...knownHeadings.entries()]
      .find(([name]) => line.toLowerCase().startsWith(`${name} `) || line.toLowerCase().startsWith(`${name}:`));
    if (inlineHeading) {
      current = { heading: inlineHeading[1], items: [] };
      extraSections.push(current);
      const content = line.slice(inlineHeading[0].length).replace(/^\s*[-:]\s*/, '');
      if (content) current.items.push(...content.split(/\s+-\s+(?=[A-Z0-9])/).map(bullet).filter(Boolean));
      continue;
    }
    const splitBullets = line.split(/\s+-\s+(?=[A-Z0-9])/);
    for (const part of splitBullets) {
      const item = bullet(part);
      if (!item) continue;
      if (current) current.items.push(item);
      else opening.push(item);
    }
  }
  result.overview = opening.join(' ').trim() || overview;
  result.extra_sections = extraSections
    .map((section) => ({ ...section, items: (section.items || []).map(bullet).filter(Boolean) }))
    .filter((section) => section.items.length);
  return result;
}

function normalizeOpportunity(category, data = {}) {
  if (category === 'internship') return normalizeInternship(data);
  if (category === 'job') return normalizeJobOverview(data);
  return { ...data, overview: clean(data.overview) };
}

module.exports = { normalizeOpportunity, normalizeInternship, normalizeJobOverview };
