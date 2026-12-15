import publicationDateModule from './publication-date.js';
const { localDateKey } = publicationDateModule;

const DAY_MS = 24 * 60 * 60 * 1000;

function getPublicationWindow(source = {}) {
  const configured = source.publication_window ||
    source.publicationWindow ||
    (source.config && (source.config.publication_window || source.config.publicationWindow));
  return configured === 'rolling_24h' ? 'rolling_24h' : 'today';
}

function isWithinPublicationWindow(published, source, now = new Date(), timeZone = 'Africa/Addis_Ababa') {
  if (!published || !Number.isFinite(Number(published.timestamp))) return false;
  const timestamp = Number(published.timestamp);
  if (getPublicationWindow(source) === 'rolling_24h') {
    return timestamp >= now.getTime() - DAY_MS && timestamp <= now.getTime();
  }
  return published.day === localDateKey(now, timeZone);
}

export default { getPublicationWindow, isWithinPublicationWindow };
