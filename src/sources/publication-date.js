const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8,
  september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

function localDateKey(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function dateKeyTimestamp(day) {
  const [, year, month, date] = day.match(/^(\d{4})-(\d{2})-(\d{2})$/) || [];
  return year ? Date.UTC(Number(year), Number(month) - 1, Number(date), 12) : null;
}

function shiftedLocalDay(now, days, timeZone) {
  const today = localDateKey(now, timeZone);
  const [, year, month, date] = today.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const shifted = new Date(Date.UTC(Number(year), Number(month) - 1, Number(date) - days, 12));
  return localDateKey(shifted, timeZone);
}

function localDateTimeTimestamp(day, timeZone) {
  const [, year, month, date] = day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const target = Date.UTC(Number(year), Number(month) - 1, Number(date));
  let timestamp = target;
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp))
      .map(({ type, value }) => [type, value]));
    const represented = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    const correction = target - represented;
    timestamp += correction;
    if (!correction) break;
  }
  return timestamp;
}

function localDayBounds(now = new Date(), timeZone = 'Africa/Addis_Ababa') {
  const day = localDateKey(now, timeZone);
  const nextDay = shiftedLocalDay(now, -1, timeZone);
  return {
    start: new Date(localDateTimeTimestamp(day, timeZone)).toISOString(),
    end: new Date(localDateTimeTimestamp(nextDay, timeZone)).toISOString(),
  };
}

function absoluteDate(value, timeZone) {
  let match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const day = value;
    return { day, timestamp: dateKeyTimestamp(day) };
  }

  match = value.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (!match) match = value.match(/^(\d{1,2})\s+([A-Za-z]+)\.?\s+(\d{4})$/);
  if (match) {
    const monthName = /^\d/.test(match[1]) ? match[2] : match[1];
    const dayNumber = /^\d/.test(match[1]) ? Number(match[1]) : Number(match[2]);
    const year = Number(match[3]);
    const month = MONTHS[monthName.toLowerCase()];
    if (month !== undefined && dayNumber >= 1 && dayNumber <= 31) {
      const day = `${year}-${String(month + 1).padStart(2, '0')}-${String(dayNumber).padStart(2, '0')}`;
      return { day, timestamp: dateKeyTimestamp(day) };
    }
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  return { day: localDateKey(date, timeZone), timestamp };
}

function parsePublicationDate(value, timeZone = 'Africa/Addis_Ababa', now = new Date()) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim()
    .replace(/^(?:(?:date\s+)?(?:posted|published)|added(?:\s+on)?)\s*[:\-]?\s*/i, '')
    .replace(/^\s*[:\-]\s*/, '')
    .replace(/\s+\bby\s+.+$/i, '')
    .trim();
  if (!text) return null;

  if (/^(?:today|just now|a few seconds ago)$/i.test(text)) {
    const timestamp = now.getTime();
    return { day: localDateKey(now, timeZone), timestamp };
  }
  if (/^yesterday$/i.test(text)) {
    const day = shiftedLocalDay(now, 1, timeZone);
    return { day, timestamp: dateKeyTimestamp(day) };
  }

  const relative = text.match(/^(a|an|\d+)\s+(minutes?|mins?|hours?|hrs?|days?|weeks?)\s+ago$/i);
  if (relative) {
    const amount = relative[1] === 'a' || relative[1] === 'an' ? 1 : Number(relative[1]);
    const unit = relative[2].toLowerCase().replace(/s$/, '');
    if (['minute', 'min', 'hour', 'hr'].includes(unit)) {
      const duration = unit === 'minute' || unit === 'min' ? 60_000 : 3_600_000;
      const timestamp = now.getTime() - amount * duration;
      return { day: localDateKey(new Date(timestamp), timeZone), timestamp };
    }
    const days = amount * (unit === 'week' ? 7 : 1);
    const day = shiftedLocalDay(now, days, timeZone);
    return { day, timestamp: dateKeyTimestamp(day) };
  }

  return absoluteDate(text, timeZone);
}

function extractPublicationValue(value) {
  const lines = String(value || '').replace(/\u00a0/g, ' ').split(/\r?\n/);
  const label = /^(?:date\s+(?:posted|published)|posted|published|added(?:\s+on)?)\s*[:\-]?\s*(.*)$/i;
  for (let index = 0; index < lines.length; index++) {
    const match = lines[index].trim().match(label);
    if (!match) continue;
    const inline = match[1].trim();
    if (inline) return inline;
    const next = lines[index + 1] && lines[index + 1].trim();
    if (next && !/^(?:deadline|experience|salary|location|company|job type)\b/i.test(next)) return next;
  }

  return null;
}

module.exports = { extractPublicationValue, localDateKey, localDayBounds, parsePublicationDate };
