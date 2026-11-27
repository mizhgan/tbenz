const asyncHandler = require('../utils/asyncHandler');
const { HttpError } = require('../middleware/errorHandler');
const Station = require('../models/Station');
const StationSnapshot = require('../models/StationSnapshot');
const { getStationForecast } = require('../services/forecastService');
const { getSource } = require('../services/sourceRegistry');
const { describeSourceHealth } = require('../utils/sourceHealth');
const { getSingleStationMetrics } = require('../services/metricsService');
const { parseRange, MAX_SAFE_RANGE_MS } = require('../utils/dateRange');

const METRICS_DEFAULT_RANGE_MS = 7 * 24 * 60 * 60 * 1000;
const METRICS_MAX_RANGE_MS = MAX_SAFE_RANGE_MS;

// Doubles as the admin UI's station-watchlist picker (small `q`+`limit`
// searches, the original use) and the "Станции" browse page's fuller list
// (region/status/matchState filters, a bigger limit, a richer projection) -
// same endpoint, same array response shape either way, so the original
// callers keep working unchanged with the extra fields simply unused.
const listStations = asyncHandler(async (req, res) => {
  const query = {};
  if (req.query.region) query.regions = req.query.region;
  if (req.query.status) query.lastStatus = req.query.status;
  // "matched"/"unmatched" here means "has any secondary source link at all"
  // (see Station.sourceLinks) - a per-source-key filter would need a real
  // 3rd source to be worth building; today there's only ever one anyway.
  if (req.query.matchState === 'matched') query['sourceLinks.0'] = { $exists: true };
  else if (req.query.matchState === 'unmatched') query['sourceLinks.0'] = { $exists: false };

  const q = (req.query.q || '').trim();
  if (q) {
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(escaped, 'i');
    query.$or = [{ name: pattern }, { address: pattern }];
  }

  const limit = Math.min(Number(req.query.limit) || 20, 500);
  const stations = await Station.find(query, {
    name: 1,
    address: 1,
    regions: 1,
    lat: 1,
    lon: 1,
    lastStatus: 1,
    lastSeenAt: 1,
    sourceLinks: 1,
  })
    .sort({ name: 1 })
    .limit(limit)
    .lean();
  res.json(stations);
});

const getStation = asyncHandler(async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new HttpError(404, 'Station not found');

  // tbankLastStatus/tbankLastFuelStatuses were added to the schema after
  // stations already existed in the database - a document last written
  // before that change simply doesn't have these keys yet (Mongo doesn't
  // retroactively add fields, and .lean() skips Mongoose's own document
  // hydration, which is the only place schema defaults get applied), so
  // they'd otherwise come back as undefined and get dropped by
  // JSON.stringify entirely - the frontend would then show a misleading
  // "нет данных" for a station that actually has real tbank data.
  // For any station that has never been matched to a secondary source,
  // lastStatus/lastFuelStatuses ARE tbank's own unblended reading by
  // construction (nothing else has ever written to them), so falling back
  // to those reproduces exactly what tbankLastStatus will say once a fresh
  // tbank poll repopulates it for real. A station that IS matched but
  // predates the field genuinely has no clean unmerged reading to fall back
  // to - that narrow case just shows "нет данных" until its next poll.
  const hasAnySourceLink = (station.sourceLinks || []).length > 0;
  if (station.tbankLastStatus === undefined) {
    station.tbankLastStatus = hasAnySourceLink ? 'no_data' : station.lastStatus;
  }
  if (station.tbankLastFuelStatuses === undefined) {
    station.tbankLastFuelStatuses = hasAnySourceLink ? [] : station.lastFuelStatuses;
  }
  if (station.tbankLastSeenAt === undefined) {
    station.tbankLastSeenAt = hasAnySourceLink ? null : station.lastSeenAt;
  }

  // Enriches the same response the map/reports' StationDetailModal already
  // consumes (an extra `sources` property is simply unused by any caller
  // that doesn't ask for it) rather than adding a second endpoint - the
  // admin station-detail view needs every matched source's own reading
  // (untouched by the merge, see mergeStatusService.js) to show side by
  // side with tbank's own and the merged result. One entry per currently-
  // linked secondary source (see services/sourceRegistry.js), replacing the
  // single hardcoded `gdebenz` key this endpoint used to return.
  const sources = [];
  for (const link of station.sourceLinks || []) {
    const sourceConfig = getSource(link.sourceKey);
    if (!sourceConfig) continue; // an unregistered/removed source's stale link
    const doc = await sourceConfig.model.findById(link.refId).lean();
    if (!doc) continue;
    const health = describeSourceHealth(doc);
    sources.push({
      ...health,
      key: sourceConfig.key,
      label: sourceConfig.label,
      id: doc._id,
      name: doc.name,
      brand: doc.brand,
      address: doc.address,
      lat: doc.lat,
      lon: doc.lon,
      status: doc.status,
      fuelTypes: doc.fuelTypes,
      // Genuine per-fuel-type readings when this source has them (alfabank
      // always, sberazs on upgraded stations - see mergeStatusService's
      // mergeStationFuelStatuses, which already prefers this over projecting
      // `status` onto `fuelTypes`) - undefined/[] for a source with none
      // (gdebenz), same "no entry, not a null one" convention as `sources`
      // itself. useSourceFuelRows.js is what actually consumes this to show
      // the same per-type distinction here that the merge already computes
      // from, instead of a coarser display-only re-derivation.
      fuelStatuses: doc.fuelStatuses || [],
      conflict: doc.conflict,
      lastSeenAt: doc.lastSeenAt,
      // Station-level genuine transaction time (sberazs's own lastPaymentAt
      // today - see SberazsStation.js's doc comment) - null/undefined for a
      // source with no such concept (gdebenz has no timestamp at all,
      // alfabank's is per-fuel already covered by fuelStatuses above).
      // Distinct from lastSeenAt right above it, which is this app's own
      // poll bookkeeping, not anything the source itself reported.
      lastTransactionAt: doc.lastTransactionAt ?? null,
    });
  }

  // lastRaw/sourceLinks/*EditedByAdmin are internal bookkeeping with no
  // public UI use - lastRaw is the full raw tbank payload (verbose, no use
  // outside debugging), sourceLinks is only ever consumed above to build
  // `sources` (the frontend never reads the raw ObjectIds), and the
  // editedByAdmin flags exist purely to stop ingestService.storeStation from
  // reverting an admin's correction (see the Station model's doc comment) -
  // stripped unconditionally (not just for anonymous callers), since nothing
  // authenticated reads them either.
  const { lastRaw, sourceLinks, nameEditedByAdmin, addressEditedByAdmin, ...publicStation } = station;
  res.json({ ...publicStation, sources });
});

/**
 * Admin correction for a station's name/brand/address - tbank sometimes
 * reports these wrong (a garbled name, a stale/off-by-one address) and
 * there's no other authoritative source to defer to, so an admin can fix
 * them directly. name/address edits set nameEditedByAdmin/addressEditedByAdmin
 * (see the Station model's doc comment) so ingestService.storeStation stops
 * overwriting that field from tbank's future polls - otherwise the fix
 * would be silently reverted by the very next poll. brand has no ingest
 * write path at all (tbank doesn't report one), so it's just a plain field.
 */
const updateStationDetails = asyncHandler(async (req, res) => {
  const station = await Station.findById(req.params.id);
  if (!station) throw new HttpError(404, 'Station not found');

  const { name, brand, address } = req.body || {};
  if (name !== undefined) {
    station.name = String(name).trim() || null;
    station.nameEditedByAdmin = true;
  }
  if (brand !== undefined) {
    station.brand = String(brand).trim() || null;
  }
  if (address !== undefined) {
    station.address = String(address).trim() || null;
    station.addressEditedByAdmin = true;
  }
  await station.save();

  res.json(station);
});

const getStationHistory = asyncHandler(async (req, res) => {
  const station = await Station.findById(req.params.id);
  if (!station) throw new HttpError(404, 'Station not found');

  const query = { station: station._id };
  if (req.query.from || req.query.to) {
    query.polledAt = {};
    if (req.query.from) query.polledAt.$gte = new Date(req.query.from);
    if (req.query.to) query.polledAt.$lte = new Date(req.query.to);
  }

  // Sort descending to grab the *most recent* `limit` snapshots (the common
  // case: no from/to, just "recent history for a card/chart") - sorting
  // ascending-then-limit would instead keep the oldest ones whenever a
  // station has more history than `limit`, silently dropping everything
  // since. Reversed back to chronological order before responding, since
  // every consumer (StationHistoryChart.vue, stationCard.js) expects
  // oldest -> newest.
  const limit = Math.min(Number(req.query.limit) || 500, 5000);
  const snapshots = await StationSnapshot.find(query)
    .select('-raw')
    .sort({ polledAt: -1 })
    .limit(limit);
  snapshots.reverse();

  // No server-side memoization here (unlike getForecast below) - query-param
  // variety (from/to/limit) is high enough that a cache key would rarely
  // hit; browser/intermediary caching via this header still helps for the
  // common repeat-open-same-station case within the window.
  res.set('Cache-Control', 'public, max-age=120');
  res.json(snapshots);
});

const getForecast = asyncHandler(async (req, res) => {
  const station = await Station.findById(req.params.id);
  if (!station) throw new HttpError(404, 'Station not found');

  const hoursAhead = Math.min(Math.max(Number(req.query.hoursAhead) || 24, 1), 72);
  const lookbackDays = Math.min(Math.max(Number(req.query.lookbackDays) || 28, 1), 180);
  const tz = req.query.tz || undefined;

  const forecast = await getStationForecast(station._id, { hoursAhead, lookbackDays, tz });
  res.set('Cache-Control', 'public, max-age=300');
  res.json(forecast);
});

/**
 * The same availability/outage numbers StationDetailModal.vue's
 * "Надёжность" tiles show, scoped to just this one station - see
 * metricsService.getSingleStationMetrics's own doc comment for why this
 * exists instead of the modal picking its station out of the region-wide
 * /regions/:id/metrics/stations response (that endpoint computes all ~100
 * stations' history to answer a question about one of them).
 */
const getStationReliability = asyncHandler(async (req, res) => {
  const station = await Station.findById(req.params.id, { _id: 1 }).lean();
  if (!station) throw new HttpError(404, 'Station not found');

  const { from, to } = parseRange(req.query, {
    defaultRangeMs: METRICS_DEFAULT_RANGE_MS,
    maxRangeMs: METRICS_MAX_RANGE_MS,
  });
  const reliability = await getSingleStationMetrics(station._id, { from, to });
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ from, to, reliability });
});

module.exports = {
  listStations,
  getStation,
  updateStationDetails,
  getStationHistory,
  getForecast,
  getStationReliability,
};
