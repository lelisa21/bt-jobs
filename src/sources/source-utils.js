const net = require('node:net');

const clean = (value) =>
  (value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const host = (value) => value.replace(/^www\./, '');

function absolute(href, base) {
  try {
    const url = new URL(href, base);
    if (!/^https?:$/.test(url.protocol)) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

function normalizedUrl(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.href.replace(/\/$/, '').toLowerCase();
  } catch {
    return '';
  }
}

function finalResponseUrl(response, fallback) {
  return response.request && response.request.res && response.request.res.responseUrl ||
    response.request && response.request._redirectable && response.request._redirectable._currentUrl ||
    fallback;
}

function isSafeDestination(value) {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    if (url.username || url.password || net.isIP(hostname)) return false;
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) return false;
    if (/^(?:127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(hostname)) return false;
    const private172 = hostname.match(/^172\.(\d+)\./);
    if (private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31) return false;
    return true;
  } catch {
    return false;
  }
}

module.exports = { clean, host, absolute, normalizedUrl, finalResponseUrl, isSafeDestination };
