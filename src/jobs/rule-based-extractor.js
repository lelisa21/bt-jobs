import * as cheerio from 'cheerio';
import applicationLinkModule from './application-link.js';
const { isDirectApplicationUrl } = applicationLinkModule;

const TECH_ROLE = new RegExp([
  '\\bsoftware (?:engineer|developer|programmer|tester)\\b',
  '\\bcomputer programmer\\b',
  '\\bERP(?:Next)? developer\\b',
  '\\bAPI (?:engineer|developer)\\b',
  '\\b(?:software,? )?web\\s*(?:and|&)\\s*app (?:engineer|developer)\\b',
  '\\b(?:web|front[- ]?end|back[- ]?end|full[- ]?stack|mobile|android|ios) (?:app )?(?:engineer|developer)\\b',
  '\\b(?:software|data science|cybersecurity) (?:engineering )?(?:intern|internship|trainee)\\b',
  '\\b(?:network (?:engineer|administrator)|network and systems? administrator)\\b',
  '\\bdata cent(?:er|re) engineer\\b',
  '\\bsystems? (?:administrator|engineer|analyst)\\b',
  '\\b(?:devops|cloud|security|application support) engineer\\b',
  '\\bdata (?:scientist|analyst|engineer)\\b',
  '\\bmachine learning engineer\\b',
  '\\b(?:artificial intelligence|AI) (?:engineer|specialist)\\b',
  '\\b(?:database administrator|DBA|cybersecurity (?:specialist|analyst|engineer)|information security analyst|ethical hacker|penetration tester)\\b',
  '\\b(?:hardware engineer|QA engineer|quality assurance engineer|UX designer|UI designer|product designer)\\b',
  '\\b(?:IT support (?:officer|engineer|specialist)|technical support (?:engineer|specialist)|help desk (?:technician|officer)|computer systems analyst|business intelligence analyst|IT project manager)\\b',
  '\\b(?:IT|ICT) officer\\b',
  '\\b(?:IT|ICT) (?:systems? administrator|network engineer|support specialist)\\b',
].join('|'), 'i');

const NON_TECH_ROLE = /\b(?:tender|marketing|sales|account(?:ant|ing)|finance|human resources|HR officer|driver|civil engineer|electrical engineer|mechanical engineer|chemical engineer|construction engineer|teacher|lecturer|nurse|doctor|secretary|customer relations|customer service|dispatcher|sustainability)\b/i;
const CLOSED_JOB = /\b(?:no longer accepting applications|applications? (?:are|is) closed|(?:job|position|vacancy|vacancies).{0,30}\bclosed\b|position (?:is )?filled|vacancy (?:is )?filled)\b/i;
const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const plain = (value) => clean(value).replace(/\*\*/g, '').replace(/[`*_]/g, '');

const SECTION_HEADERS = [
  ['about', /^(?:about (?:the )?(?:role|job|company)|job description|job overview|job summary|role summary|position summary|overview)$/i],
  ['responsibilities', /^(?:(?:(?:key|main) )?(?:duties and )?responsibilities|(?:main )?duties|tasks|what you will do|role and responsibilities)$/i],
  ['requirements', /^(?:(?:job )?requirements(?: and qualifications)?|qualifications|minimum requirements|job requirements and qualifications|required qualifications)$/i],
  ['experience', /^(?:work )?experience(?: required| level)?$/i],
  ['education', /^(?:education|educational requirements?|academic qualifications?)$/i],
  ['salaryBenefits', /^(?:salary(?:\s*(?:&|and)\s*benefits?)?|benefits?|compensation|remuneration|what we offer|our offer)$/i],
  ['additionalSkills', /^(?:additional skills?|technical skills?|core competencies|general competencies)$/i],
  ['skills', /^skills$/i],
  ['howToApply', /^(?:how to apply|application process|application instructions|apply now)$/i],
];

const FIELD_LABELS = /^(?:company|employer|organization|organisation|location|place of work|workplace|job type|employment type|deadline|closing date|posted|published|qualification|education|experience|vacancies|positions|salary|salary & benefits|salary and benefits|application deadline|level|job summary|job requirements|additional requirements|technical skills|required skills|skills|about the company|quick actions|report this job|share vacancy)$/i;
const METADATA_PREFIX = /^(?:company|employer|organization|organisation|location|place of work|workplace|job type|employment type|deadline|closing date|posted|published|qualification|education|experience|vacancies|positions|salary|application deadline|level)\s*(?::|-|\s)\s*\S/i;

function parseSections(lines) {
  const sections = {};
  let current = null;
  const isGenericHeading = (line) => {
    const heading = line.replace(/:$/, '').trim();
    if (!heading || heading.length > 72 || FIELD_LABELS.test(heading) || /^[-•*]/.test(line)) return false;
    if (/[.!?]$/.test(heading) || /\b(?:years?|months?)\b/i.test(heading)) return false;
    if (line.trim().endsWith(':')) return true;
    const letters = heading.replace(/[^A-Za-z]/g, '');
    return letters.length >= 4 &&
      letters === letters.toUpperCase() &&
      heading.split(/\s+/).length <= 8;
  };
  for (const line of lines) {
    const heading = line.replace(/:$/, '').trim();
    const section = SECTION_HEADERS.find(([, pattern]) => pattern.test(heading));
    if (section) {
      current = section[0];
      sections[current] ||= [];
    } else if (FIELD_LABELS.test(heading)) {
      current = null;
    } else if (current && !['requirements', 'responsibilities'].includes(current) && METADATA_PREFIX.test(line)) {
      current = null;
    } else if (isGenericHeading(line)) {
      if (['about', 'requirements', 'responsibilities', 'howToApply'].includes(current)) {
        sections[current].push(heading);
        continue;
      }
      sections.extraSections ||= [];
      sections.extraSections.push({ heading, items: [] });
      current = `extraSections:${sections.extraSections.length - 1}`;
    } else if (current) {
      const extraIndex = current.match(/^extraSections:(\d+)$/);
      if (extraIndex) sections.extraSections[Number(extraIndex[1])].items.push(line);
      else sections[current].push(line);
    }
  }
  return sections;
}

function labeledValue(lines, labels) {
  const inline = new RegExp(`^(?:${labels})(?:\\s*[:\\-]\\s*|\\s+)(.+)$`, 'i');
  for (const line of lines) {
    const match = line.match(inline);
    if (match) return plain(match[1].replace(/^[\s:–—-]+/, '')) || null;
  }

  const exact = new RegExp(`^(?:${labels})\\s*[:\\-]?$`, 'i');
  const knownLabel = /^(?:company|employer|organization|organisation|location|workplace|job type|employment type|deadline|posted|qualification|education|experience|vacancies|positions|salary|closing date)\s*[:\-]?$/i;
  for (let index = 0; index < lines.length; index++) {
    if (!exact.test(lines[index])) continue;
    const next = lines[index + 1];
    if (next && !knownLabel.test(next)) return plain(next) || null;
  }
  return null;
}

function parseDate(value) {
  const text = clean(value);
  const isoMatch = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const monthPattern = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
  const monthFirst = text.match(new RegExp(`\\b(${monthPattern})\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'i'));
  const dayFirst = text.match(new RegExp(`\\b(\\d{1,2})\\s+(${monthPattern})\\.?\\s+(\\d{4})\\b`, 'i'));
  let date;
  if (isoMatch) {
    date = new Date(Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])));
  } else if (monthFirst || dayFirst) {
    const monthName = (monthFirst ? monthFirst[1] : dayFirst[2]).slice(0, 3).toLowerCase();
    const month = monthNames.indexOf(monthName);
    const day = Number(monthFirst ? monthFirst[2] : dayFirst[1]);
    const year = Number(monthFirst ? monthFirst[3] : dayFirst[3]);
    date = new Date(Date.UTC(year, month, day));
    if (date.getUTCMonth() !== month || date.getUTCDate() !== day) date = null;
  } else {
    const timestamp = Date.parse(text);
    if (Number.isFinite(timestamp)) date = new Date(timestamp);
  }
  if (!date || !Number.isFinite(date.getTime())) return { display: text || null, iso: null };
  return {
    display: new Intl.DateTimeFormat('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date),
    iso: date.toISOString().slice(0, 10),
  };
}

function bullets(lines) {
  return lines
    .map((line) => line.replace(/^\s*[-•*]\s*/, ''))
    .map(plain)
    .filter(Boolean);
}

function splitSkills(value) {
  return String(value || '')
    .split(/[,;]/)
    .map(plain)
    .filter(Boolean);
}

function plainHtml(value) {
  const $ = cheerio.load(String(value || ''), null, false);
  $('br').replaceWith('\n');
  $('li').prepend('- ');
  $('p, li, h1, h2, h3, h4, h5, h6').append('\n');
  return $.root().text().split(/\r?\n/).map(clean).filter(Boolean).join('\n');
}

function buildHashtags(title, skills, company, location) {
  const tags = [];
  const rank = title.match(/\b(senior|junior|lead)\b/i)?.[1] || '';
  if (/network/i.test(title)) {
    const networkRole = /network.{0,30}administrator/i.test(title) ? 'NetworkAdministrator' : 'NetworkEngineer';
    tags.push(`${rank}${networkRole}`, 'Networking');
  }
  if (/system/i.test(title)) tags.push('SystemAdministrator');
  if (/software|developer|programmer/i.test(title)) tags.push('SoftwareJobs');
  if (/data/i.test(title)) tags.push('DataJobs');
  if (/cyber|security/i.test(title)) tags.push('CyberSecurity');
  const skillTags = [
    [/\blinux\b/i, 'Linux'],
    [/\b(?:maria|mysql|postgres(?:ql)?|database|sql)\b/i, 'Databases'],
    [/\bpython\b/i, 'Python'],
    [/\bjava\b/i, 'Java'],
    [/\bcloud\b/i, 'Cloud'],
    [/\baws\b/i, 'AWS'],
    [/\bazure\b/i, 'Azure'],
  ];
  tags.push(...skillTags
    .filter(([pattern]) => skills.some((skill) => pattern.test(skill)))
    .map(([, tag]) => tag));
  tags.push('ITJobs');
  if (company) tags.push(company.split(/\s+/).slice(0, 2).join(''));
  if (location) tags.push(location.split(',')[0].replace(/\s+/g, ''));
  tags.push('Ethiopia');
  return [...new Set(tags)].slice(0, 8);
}

function extractListingDetails(detail) {
  const title = plain(detail.title);
  const text = String(detail.text || '');
  const lines = text.split(/\r?\n/).map(plain).filter(Boolean);
  const sections = parseSections(lines);
  const posting = detail.jobPosting || {};
  const sourceRequirements = bullets(sections.requirements || []);
  const requirements = sourceRequirements.filter((item) =>
    !/^(?:education|(?:work )?experience)\s*:/i.test(item) &&
    !FIELD_LABELS.test(item.replace(/:$/, '').trim())
  );
  const responsibilities = bullets(sections.responsibilities || []);
  const additionalSkills = bullets(sections.additionalSkills || []);
  const skillItems = splitSkills(posting.skills);
  const extras = [];
  if (sections.salaryBenefits && sections.salaryBenefits.length) {
    const salaryBenefits = bullets(sections.salaryBenefits);
    if (salaryBenefits.length) extras.push({ heading: 'Salary & Benefits', items: salaryBenefits });
  }
  if (additionalSkills.length) extras.push({ heading: 'Additional Skills', items: additionalSkills });
  if (skillItems.length) extras.push({ heading: 'Skills', items: skillItems });
  if (sections.extraSections && sections.extraSections.length) {
    sections.extraSections.forEach((section) => {
      const items = bullets(section.items);
      if (items.length) extras.push({ heading: section.heading, items });
    });
  }

  const educationDetail = bullets(sections.education || []).join(' ') || null;
  const qualificationDetail = sourceRequirements.find((item) =>
    /computer science|information technology|degree|diploma|bachelor|master/i.test(item)
  );
  const qualification = educationDetail ||
    (qualificationDetail && qualificationDetail.replace(/^education\s*:\s*/i, '')) ||
    posting.qualification ||
    labeledValue(lines, 'qualifications?|education(?:al requirement)?') ||
    null;
  const experienceDetail = sourceRequirements.find((item) => /^(?:work )?experience\s*:/i.test(item)) ||
    sourceRequirements.find((item) =>
      /\b(?:work experience|experience)\b.*\b\d+\s*\+?\s*(?:years?|months?)\b|\b\d+\s*\+?\s*(?:years?|months?)\b.*\bexperience\b/i.test(item)
    );
  const experience = bullets(sections.experience || []).join(' ') ||
    (experienceDetail && experienceDetail.replace(/^(?:work )?experience\s*:\s*/i, '')) ||
    posting.experience ||
    labeledValue(lines, 'experience(?: required)?') ||
    sourceRequirements.find((item) => /\b\d+\s*\+?\s*(?:years?|months?)\b/i.test(item)) ||
    null;
  const deadlineValue = posting.deadline || labeledValue(lines, 'application deadline|closing date|deadline');
  const deadline = parseDate(deadlineValue);
  const about = (sections.about || []).filter((line) =>
    !/^(?:place of work|salary(?:\s*&\s*benefits?)?|location|workplace)\b/i.test(line)
  );
  const aboutText = about.join(' ') || null;
  const applySection = sections.howToApply || [];
  const phoneFromText = text.match(/\b(?:tel(?:ephone)?|phone)\.?\s*[:\-]?\s*([+\d][\d\s().-]{5,}\d)/i)?.[1];
  const candidates = Array.isArray(detail.candidates) ? detail.candidates : [];
  const emailCandidates = candidates
    .map((candidate) => {
      const match = String(candidate).match(/^email\s*->\s*([^;]+)(?:;\s*subject\s*->\s*(.+))?$/i);
      return match ? { email: clean(match[1]), subject: clean(match[2] || '') || null } : null;
    })
    .filter(Boolean);
  const emails = [...new Set(emailCandidates.map(({ email }) => email))];
  const emailSubject = emailCandidates.find(({ subject }) => subject)?.subject || null;
  const phones = [...new Set([
    ...candidates.map((candidate) => String(candidate).match(/^phone\s*->\s*(.+)$/i)?.[1]).filter(Boolean),
    phoneFromText && clean(phoneFromText),
  ].filter(Boolean))];
  const applicationCandidates = candidates
    .map((candidate) => {
      const value = String(candidate);
      const match = value.match(/->\s*(https?:\/\/\S+)/i);
      if (!match) return null;
      const url = match[1].replace(/[),.;]+$/, '');
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return null;
      }
      if (!/^https?:$/.test(parsed.protocol)) return null;
      const label = value.slice(0, value.indexOf('->')).toLowerCase();
      if (!isDirectApplicationUrl(parsed.href, detail.url, label)) return null;
      const score = /(?:^|\/)(?:job[-_]?application|application[-_]?form|apply[-_]?now)(?:\/|$)/i.test(parsed.pathname)
        ? 0
        : /forms\.gle|docs\.google\.com\/forms|forms\.office\.com|typeform|jotform/i.test(parsed.hostname + parsed.pathname)
          ? 1
          : 2;
      return { url: parsed.href, score, resolvedFrom: value.slice(0, value.indexOf('->')).replace(/["']/g, '').trim() || 'source listing' };
    })
    .filter(Boolean)
    .sort((left, right) => left.score - right.score);
  const applicationUrl = applicationCandidates[0]?.url || null;
  const instructions = applySection.join(' ') || null;
  const company = posting.company ||
    labeledValue(lines, 'company(?: name)?|employer|organization|organisation') ||
    null;
  const publishedAt = detail.publishedAt ||
    posting.publishedAt ||
    labeledValue(lines, 'date posted|date published|posted|published') ||
    null;
  const applicationLocation = applySection
    .slice(instructions ? applySection.indexOf(instructions) + 1 : 0)
    .filter((line) =>
      !phones.some((phone) => line.includes(phone)) &&
      !(company && line.toLowerCase() === company.toLowerCase()) &&
      /sub[\s-]?city|w[e]?ereda|head office|floor|in front of|building|kebele/i.test(line)
    )
    .join(', ') || null;
  const method = applicationUrl
    ? 'link'
    : emails.length && phones.length ? 'email_and_phone'
      : emails.length ? 'email'
        : phones.length ? 'phone'
          : applicationLocation || /in person|at the head office/i.test(instructions || '') ? 'in_person'
            : 'platform_only';
  const skillsForTags = [...additionalSkills, ...skillItems];

  return {
    title,
    company,
    location: posting.location || labeledValue(lines, 'job location|location'),
    job_type: posting.jobType || labeledValue(lines, 'employment type|job type'),
    work_arrangement: posting.workplace || labeledValue(lines, 'workplace|work arrangement'),
    qualification,
    experience,
    vacancies: posting.vacancies || labeledValue(lines, 'number of vacancies|vacancies|positions'),
    salary_benefits: posting.salaryBenefits ||
      labeledValue(lines, 'salary(?:\\s*&\\s*benefits?)?|benefits?'),
    deadline: deadline.display,
    deadline_iso: posting.deadlineIso || deadline.iso,
    posted_at: publishedAt,
    overview: aboutText || plainHtml(posting.description) || null,
    responsibilities,
    requirements,
    extra_sections: extras,
    application_location: applicationLocation,
    apply: {
      method,
      emails,
      phones,
      url: applicationUrl,
      instructions,
      email_subject: emailSubject,
      resolved_from: applicationCandidates[0]?.resolvedFrom || (emails.length ? 'email near application instructions' : phones.length ? 'phone near application instructions' : null),
    },
    hashtags: buildHashtags(title, skillsForTags, company, posting.location || ''),
  };
}

function getRuleBasedJobRejection(detail) {
  const title = plain(detail && detail.title);
  const text = String(detail && detail.text || '');
  if (!title) return { code: 'MISSING_TITLE', message: 'The listing has no usable title.' };
  if (text.trim().length < 80) return { code: 'DESCRIPTION_TOO_SHORT', message: 'The listing text is too short to assess.' };
  if (NON_TECH_ROLE.test(title)) {
    return { code: 'EXCLUDED_NON_TECH_ROLE', message: 'The title matches an explicitly excluded non-technology role.' };
  }
  if (!TECH_ROLE.test(title)) {
    return { code: 'TECH_ROLE_NOT_RECOGNIZED', message: 'The title does not match the supported technology-role list.' };
  }
  if (CLOSED_JOB.test(text)) {
    return { code: 'APPLICATIONS_CLOSED', message: 'The listing indicates applications are closed.' };
  }
  return null;
}

function extractRuleBasedJob(detail) {
  if (getRuleBasedJobRejection(detail)) return null;
  const title = plain(detail.title);

  return {
    ...extractListingDetails(detail),
    is_relevant: true,
    reason: 'Matched a specific technology-role title using the rule-based filter.',
  };
}

function enrichJobWithListingDetails(job, detail) {
  const source = extractListingDetails(detail);
  const merged = { ...source, ...job };
  const scalarFields = [
    'title', 'company', 'location', 'job_type', 'work_arrangement', 'qualification',
    'experience', 'vacancies', 'salary_benefits', 'deadline', 'deadline_iso',
    'posted_at', 'overview', 'application_location',
  ];
  scalarFields.forEach((field) => {
    merged[field] = ['overview', 'qualification', 'experience'].includes(field)
      ? source[field] || job[field] || null
      : job[field] || source[field] || null;
  });
  ['responsibilities', 'requirements'].forEach((field) => {
    merged[field] = [...new Set([
      ...(Array.isArray(source[field]) ? source[field] : []),
      ...(Array.isArray(job[field]) ? job[field] : []),
    ])];
  });

  const sectionMap = new Map();
  [...source.extra_sections, ...(Array.isArray(job.extra_sections) ? job.extra_sections : [])]
    .forEach((section) => {
      const key = section.heading.toLowerCase();
      const existing = sectionMap.get(key);
      sectionMap.set(key, existing
        ? { ...existing, items: [...new Set([...existing.items, ...section.items])] }
        : section);
    });
  merged.extra_sections = [...sectionMap.values()];

  const sourceApply = source.apply;
  const jobApply = job.apply || {};
  merged.apply = {
    ...sourceApply,
    ...jobApply,
    method: jobApply.method === 'link'
      ? sourceApply.url ? 'link' : sourceApply.method
      : jobApply.method && jobApply.method !== 'platform_only' ? jobApply.method : sourceApply.method,
    emails: jobApply.emails && jobApply.emails.length ? jobApply.emails : sourceApply.emails,
    phones: jobApply.phones && jobApply.phones.length ? jobApply.phones : sourceApply.phones,
    url: sourceApply.url,
    instructions: sourceApply.instructions || jobApply.instructions,
  };
  merged.hashtags = [...new Set([...source.hashtags, ...(Array.isArray(job.hashtags) ? job.hashtags : [])])];
  return merged;
}

export default {
  extractRuleBasedJob,
  getRuleBasedJobRejection,
  extractListingDetails,
  enrichJobWithListingDetails,
};
