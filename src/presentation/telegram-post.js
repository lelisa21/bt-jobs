// Deterministic renderer: the AI only extracts data, the BikatTech layout lives here.
const FOLLOW = (handle) => `Follow ${handle} for more technology jobs, internships, hackathons, and opportunities.`;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const isUrl = (u) => typeof u === 'string' && /^https?:\/\/\S+$/i.test(u);
const tag = (t) => '#' + String(t).replace(/[^A-Za-z0-9]/g, '');

function render(job, ctx, maxItems, overviewMax) {
  const L = [];
  L.push(`💼 <b>${esc(clip(job.title, 150))}</b>`, '');

  const fields = [
    ['🏢', 'Company', job.company],
    ['📍', 'Location', job.location],
    ['💼', 'Job Type', job.job_type],
    ['🎓', 'Qualification', job.qualification],
    ['🧑‍💻', 'Experience', job.experience],
    ['👥', 'Vacancies', job.vacancies],
    ['📅', 'Deadline', job.deadline],
  ];
  const present = fields.filter(([, , v]) => v);
  present.forEach(([emoji, label, v]) => L.push(`${emoji} <b>${label}:</b> ${esc(clip(v, 200))}`));
  if (present.length) L.push('');

  if (job.overview) L.push('<b>Job Overview</b>', esc(clip(job.overview, overviewMax)), '');

  const list = (heading, items) => {
    if (!items.length) return;
    L.push(`<b>${esc(heading)}</b>`);
    items.slice(0, maxItems).forEach((i) => L.push(`- ${esc(clip(i, 220))}`));
    L.push('');
  };
  list('Key Responsibilities', job.responsibilities);
  list('Requirements', job.requirements);
  job.extra_sections.slice(0, 3).forEach((s) => list(s.heading, s.items));

  L.push('<b>How to Apply</b>');
  L.push(...ctx.applyLines);
  L.push('');
  L.push(`<a href="${esc(ctx.cvStudioUrl).replace(/"/g, '&quot;')}">Prepare your CV with CV Studio</a>`);
  L.push('');
  L.push(esc(FOLLOW(ctx.handle)), '');
  L.push(ctx.hashtags.join(' '));
  return L.join('\n');
}

/**
 * @returns {{text:string, buttons?:object}}
 */
function buildPost(job, item, handle = '@BikatTech', cvStudioUrl = 'https://bikatech-cv-studio.vercel.app') {
  const a = job.apply;
  const title = job.title;
  const applyLines = [];
  let buttonUrl = null;

  const emails = a.emails;
  const phones = a.phones;

  if (emails.length) {
    applyLines.push('Send your updated CV, cover letter, and educational credentials to:');
    emails.forEach((e) => applyLines.push(`📧 ${esc(e)}`));
    applyLines.push(`Email Subject: Application for ${esc(clip(title, 100))}`);
  }
  if (phones.length) {
    if (emails.length) applyLines.push('');
    applyLines.push(...phones.map((p) => `📞 ${esc(p)}`));
  }
  if (a.method === 'in_person' || (!emails.length && !phones.length && a.instructions && !isUrl(a.url))) {
    if (a.instructions) applyLines.push(`📍 ${esc(clip(a.instructions, 400))}`);
  }

  if (isUrl(a.url)) {
    buttonUrl = a.url;
  } else if (!emails.length && !phones.length && !applyLines.length) {
    buttonUrl = item.url; // platform-only (or nothing usable): send them to the original listing
  }
  if (buttonUrl) applyLines.push(`<a href="${esc(buttonUrl).replace(/"/g, '&quot;')}">Apply 👉 Here</a>`);

  const hashtags = ['#BikatTech', ...job.hashtags.map(tag).filter((t) => t.length > 1)];
  const unique = [...new Set(hashtags)].slice(0, 6);

  let maxItems = 8;
  let overviewMax = 600;
  let text = '';
  for (let i = 0; i < 6; i++) {
    text = render(job, { applyLines, hashtags: unique, handle, cvStudioUrl }, maxItems, overviewMax);
    if (text.length <= 3900) break;
    maxItems = Math.max(2, maxItems - 2);
    overviewMax = Math.max(200, overviewMax - 100);
  }

  const buttons = buttonUrl ? { inline_keyboard: [[{ text: 'Apply 👉 Here', url: buttonUrl }]] } : undefined;
  return { text, buttons };
}

module.exports = { buildPost };
