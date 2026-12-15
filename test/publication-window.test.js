import test from 'node:test';
import assert from 'node:assert/strict';
import publicationDateModule from '../src/sources/publication-date.js';
const { localDayBounds, parsePublicationDate } = publicationDateModule;
import publicationWindowModule from '../src/sources/publication-window.js';
const { getPublicationWindow, isWithinPublicationWindow } = publicationWindowModule;

const timeZone = 'Africa/Addis_Ababa';

test('local day query bounds include the full Addis Ababa calendar day in UTC', () => {
  const now = new Date('2026-12-12T06:30:00.000Z');
  assert.deepEqual(localDayBounds(now, timeZone), {
    start: '2026-12-11T21:00:00.000Z',
    end: '2026-12-12T21:00:00.000Z',
  });
});

test('default publication window accepts only the configured local calendar day', () => {
  const now = new Date('2026-05-01T22:00:00.000Z');
  const today = parsePublicationDate('2026-05-02', timeZone, now);
  const yesterday = parsePublicationDate('2026-05-01', timeZone, now);

  assert.equal(getPublicationWindow({}), 'today');
  assert.equal(isWithinPublicationWindow(today, {}, now, timeZone), true);
  assert.equal(isWithinPublicationWindow(yesterday, {}, now, timeZone), false);
  assert.equal(isWithinPublicationWindow(null, {}, now, timeZone), false);
});

test('rolling 24-hour window requires a timestamp within the past day', () => {
  const now = new Date('2026-05-02T12:00:00.000Z');
  const source = { config: { publication_window: 'rolling_24h' } };
  const within = parsePublicationDate('2026-05-01T12:01:00.000Z', timeZone, now);
  const tooOld = parsePublicationDate('2026-05-01T11:59:00.000Z', timeZone, now);
  const future = parsePublicationDate('2026-05-02T12:01:00.000Z', timeZone, now);

  assert.equal(getPublicationWindow(source), 'rolling_24h');
  assert.equal(isWithinPublicationWindow(within, source, now, timeZone), true);
  assert.equal(isWithinPublicationWindow(tooOld, source, now, timeZone), false);
  assert.equal(isWithinPublicationWindow(future, source, now, timeZone), false);
});
