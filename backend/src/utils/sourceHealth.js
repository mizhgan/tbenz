// Shared "is this matched source actually contributing right now" rule.
//
// Two different failures, both of which used to read as a live green
// reading in the UI:
//  - stale: no new reading for two hours (eight missed polls) - sberazs has
//    been serving a 2GIS captcha since 2026-11-20 while its last documents
//    still say "available";
//  - not contributing: still polling, but nothing current to say - alfabank
//    polls every 15 minutes while every fuel status has been no_data since
//    its transactions froze on 2026-11-18 (see alfabankParser's own
//    staleness rule).
//
// The same two-hour cut is applied by the merge itself (see
// secondarySourceIngestService.STALE_READING_AFTER_MS), so the UI and the
// merged result can't disagree about whose vote counted.
const SOURCE_STALE_AFTER_MS = 2 * 60 * 60 * 1000;

function hasUsableReading(status, fuelStatuses) {
  if (status && status !== 'no_data') return true;
  return (fuelStatuses || []).some((f) => f.status && f.status !== 'no_data');
}

function describeSourceHealth({ lastSeenAt, status, fuelStatuses }) {
  const stale = !lastSeenAt || Date.now() - new Date(lastSeenAt).getTime() > SOURCE_STALE_AFTER_MS;
  return { stale, contributing: !stale && hasUsableReading(status, fuelStatuses) };
}

module.exports = { describeSourceHealth, SOURCE_STALE_AFTER_MS };
