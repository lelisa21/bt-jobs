function evaluateSourceHealth(source, stats) {
  const unchanged = Number(stats.unchangedSources) > 0;
  const hasListings = Number(stats.listed) > 0 || unchanged;
  const emptyResult = !hasListings;
  const failed = Boolean(stats.errors && stats.errors.length) || emptyResult;
  const failures = failed ? Number(source.consecutive_failures || 0) + 1 : 0;
  const status = !source.enabled ? 'disabled'
    : failures >= 5 ? 'down'
      : failures >= 2 ? 'degraded'
        : hasListings && !failed ? 'healthy'
          : 'unknown';
  return {
    unchanged,
    hasListings,
    emptyResult,
    failed,
    failures,
    status,
    error: failed ? ((stats.errors || [])[0] || 'Source returned no listings.') : null,
  };
}

module.exports = { evaluateSourceHealth };
