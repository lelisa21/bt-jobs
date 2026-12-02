// Deterministic renderer: source data is normalized elsewhere; BikatTech layout lives here.
const FOLLOW = (handle) => `Follow ${handle} for more technology jobs, internships, hackathons, and opportunities.`;
const TELEGRAM_MESSAGE_LIMIT = 4096;
const BLOCK_LIMIT = 3400;
const { isDirectApplicationUrl } = require('../jobs/application-link');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const tag = (t) => '#' + String(t).replace(/[^A-Za-z0-9]/g, '');

function formatPublishedDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return value || null;
  const date = new Date(`${value}T12:00:00.000Z`);
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function splitPlainText(value, maxLength = BLOCK_LIMIT) {
  const chunks = [];
  let chunk = '';
  let escapedLength = 0;

  for (const character of Array.from(String(value))) {
    const characterLength = esc(character).length;
    if (chunk && escapedLength + characterLength > maxLength) {
      const breakAt = Math.max(chunk.lastIndexOf(' '), chunk.lastIndexOf('\n'));
      if (breakAt > 0) {
        const head = chunk.slice(0, breakAt);
        const tail = chunk.slice(breakAt);
        chunks.push(head);
        chunk = tail;
        escapedLength = esc(chunk).length;
      } else {
        chunks.push(chunk);
        chunk = '';
        escapedLength = 0;
      }
    }
    chunk += character;
    escapedLength += characterLength;
  }
  if (chunk) chunks.push(chunk);
  return chunks.length ? chunks : [''];
}

function createBlocks(job, item, handle, options = {}) {
  const blocks = [];
  const addBlock = (html, options = {}) => {
    if (!html) return;
    blocks.push({ html, ...options });
  };
  const addText = (value, { prefix = '', continuationPrefix = '', applySection = false, sectionHeading = null } = {}) => {
    splitPlainText(value).forEach((part, index) => {
      addBlock(`${index === 0 ? prefix : continuationPrefix}${esc(part)}`, { applySection, sectionHeading });
    });
  };
  const addField = (label, value) => {
    if (!value) return;
    const [first, ...rest] = splitPlainText(value);
    addBlock(`<b>${esc(label)}:</b> ${esc(first)}`);
    rest.forEach((part) => addBlock(esc(part)));
  };
  const addSection = (heading, values, { applySection = false, list = false, renderItem = null } = {}) => {
    const items = (Array.isArray(values) ? values : [values]).filter((value) => value !== null && value !== undefined && String(value).trim());
    if (!items.length) return;
    addBlock(`<b>${esc(heading)}</b>`, { keepWithNext: true, applySection, sectionHeading: heading });
    items.forEach((value) => {
      if (renderItem) renderItem(value);
      else addText(value, {
        prefix: list ? '- ' : '',
        continuationPrefix: list ? '  ' : '',
        applySection,
        sectionHeading: heading,
      });
    });
  };

  const heading = job.company && !job.title.toLowerCase().includes(job.company.toLowerCase())
    ? `${job.title} – ${job.company}`
    : job.title;
  splitPlainText(heading).forEach((part, index) => {
    addBlock(`<b>${esc(part)}</b>`, { keepWithNext: index === 0 });
  });

  [
    ['Company', job.company],
    ['Location', job.location],
    ['Job Type', job.job_type],
    ['Qualification', job.qualification],
    ['Experience', job.experience],
    ['Vacancies', job.vacancies],
    ['Deadline', job.deadline],
  ].forEach(([label, value]) => addField(label, value));

  if (job.overview) addSection('Job Overview', job.overview);
  addSection('Key Responsibilities', job.responsibilities, { list: true });
  addSection('Requirements', job.requirements, { list: true });
  const apply = job.apply || {};
  const directApplyUrl = isDirectApplicationUrl(apply.url, item.url, 'direct application')
    ? apply.url
    : null;
  const applyLines = [];
  if (apply.method && apply.method !== 'platform_only') {
    applyLines.push(`Application Method: ${apply.method.replace(/_/g, ' ')}`);
  }
  if (directApplyUrl) applyLines.push('Use the Apply Here button below to open the application form.');
  if (apply.instructions) applyLines.push(apply.instructions);
  if (!directApplyUrl && !apply.instructions && !(apply.emails || []).length && !(apply.phones || []).length && !job.application_location) {
    applyLines.push(`Apply on ${item.source || 'the source website'} using the source listing.`);
  }
  if (job.application_location) applyLines.push(`Application Location: ${job.application_location}`);
  const emailSet = new Set(Array.isArray(apply.emails) ? apply.emails : []);
  if (Array.isArray(apply.emails) && apply.emails.length) {
    applyLines.push('Application Email:');
    applyLines.push(...apply.emails);
    applyLines.push(`Email Subject: ${apply.email_subject || `Application for ${job.title}`}`);
  }
  if (Array.isArray(apply.phones) && apply.phones.length) {
    applyLines.push(...apply.phones.map((phone) => `Phone: ${phone}`));
  }
  addSection('How to Apply', applyLines, {
    applySection: true,
    renderItem: (value) => {
      if (emailSet.has(value)) addBlock(`<code>${esc(value)}</code>`, { applySection: true, sectionHeading: 'How to Apply' });
      else addText(value, { applySection: true, sectionHeading: 'How to Apply' });
    },
  });

  // Optional source-specific fields follow the required BikatTech job template.
  (Array.isArray(job.extra_sections) ? job.extra_sections : [])
    .forEach((section) => addSection(section.heading, section.items, { list: true }));
  addField('Work Arrangement', job.work_arrangement);
  addField('Salary & Benefits', job.salary_benefits);
  addField('Published', formatPublishedDate(job.posted_at));

  addText(FOLLOW(handle));
  const hashtags = ['#BikatTech', ...(Array.isArray(job.hashtags) ? job.hashtags.map(tag) : [])];
  addText([...new Set(hashtags)].join(' '));

  const fallback = !directApplyUrl && !apply.instructions && !(apply.emails || []).length &&
    !(apply.phones || []).length && !job.application_location;
  const keyboard = [];
  if (directApplyUrl) keyboard.push({ text: 'Apply Here', url: directApplyUrl });
  if (fallback) keyboard.push({ text: `Apply on ${item.source || 'source'}`, url: item.url });
  if (options.showSourceButton && item.url && !fallback) keyboard.push({ text: 'Source', url: item.url });
  return { blocks, buttons: keyboard.length ? { inline_keyboard: [keyboard] } : null };
}

function packBlocks(blocks, buttons) {
  const messages = [];
  let current = [];
  let currentLength = 0;

  const flush = () => {
    if (!current.length) return;
    const message = {
      text: current.map((block) => block.html).join('\n'),
      applySection: current.some((block) => block.applySection),
      applyHeading: current.some((block) => block.sectionHeading === 'How to Apply' && block.html.startsWith('<b>')),
    };
    messages.push(message);
    current = [];
    currentLength = 0;
  };

  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (!block.html) {
      if (current.length && current[current.length - 1].html) {
        current.push(block);
        currentLength++;
      }
      continue;
    }
    if (block.html.length > TELEGRAM_MESSAGE_LIMIT) {
      throw new Error(`Rendered Telegram content block exceeds the ${TELEGRAM_MESSAGE_LIMIT}-character limit`);
    }

    const next = blocks[index + 1];
    const separatorLength = current.length ? 1 : 0;
    const nextLength = next && next.html ? next.html.length + 1 : 0;
    if (block.keepWithNext && current.length &&
        currentLength + separatorLength + block.html.length + nextLength > TELEGRAM_MESSAGE_LIMIT) {
      flush();
    }

    const length = (current.length ? 1 : 0) + block.html.length;
    if (currentLength + length > TELEGRAM_MESSAGE_LIMIT) flush();
    current.push(block);
    currentLength += (currentLength ? 1 : 0) + block.html.length;
  }
  flush();

  if (messages.length > 1) {
    for (let index = 1; index < messages.length; index++) {
      const continuation = messages[index].applySection && !messages[index].applyHeading
        ? '<b>How to Apply (continued)</b>'
        : '<b>Continued</b>';
      messages[index].text = `${continuation}\n\n${messages[index].text}`;
      if (messages[index].text.length > TELEGRAM_MESSAGE_LIMIT) {
        throw new Error(`Telegram continuation exceeds the ${TELEGRAM_MESSAGE_LIMIT}-character limit`);
      }
    }
  }
  const applyMessage = messages.findLastIndex((message) => message.applySection);
  if (applyMessage >= 0 && buttons) messages[applyMessage].buttons = buttons;
  messages.forEach((message) => {
    delete message.applySection;
    delete message.applyHeading;
  });
  return messages;
}

/**
 * Renders every extracted field without clipping and splits long posts at section
 * boundaries. The application keyboard is attached to the message containing
 * the How to Apply section.
 * @returns {{messages:Array<{text:string,buttons?:object}>,text:string,buttons?:object}}
 */
function buildPost(job, item, handle = '@BikatTech', options = {}) {
  const { blocks, buttons } = createBlocks(job, item, handle, options);
  const messages = packBlocks(blocks, buttons);
  return {
    messages,
    text: messages[0] && messages[0].text,
    buttons: messages[0] && messages[0].buttons,
  };
}

module.exports = { buildPost, TELEGRAM_MESSAGE_LIMIT };
