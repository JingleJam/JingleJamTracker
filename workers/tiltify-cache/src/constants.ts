const EVENT_API_PATH = '/api/v1/event'; // API Path for the event (totals, causes, history and top campaigns)
const CAMPAIGNS_API_PATH = '/api/v1/campaigns'; // API Path for the paginated and searchable campaign list
const CAMPAIGN_API_PATH = '/api/v1/campaigns/:campaign'; // API Path for a single campaign or team event (by id), with live Tiltify data
const CAUSES_API_PATH = '/api/v1/causes'; // API Path for the list of causes
const CAUSE_API_PATH = '/api/v1/causes/:cause'; // API Path for a single cause and its top campaigns (by slug or id)
const TIMELINE_API_PATH = '/api/v1/timeline'; // API Path for the current event's total over time
const REFRESH_API_PATH = '/api/v1/refresh'; // API Path (admin only) to refresh all the data now
const CHECK_ALARM_PATH = '/internal/check-alarm'; // Path the cron calls on each Durable Object to check its alarm. Pages never forwards it, so it isn't public.

// Name of the Durable Object instances the site uses. Must match CACHE_NAME in functions/api/handler.ts.
const DURABLE_OBJECT_NAME = 'tiltify-cache-2026';

// Paths from the 2025 event, which keep serving their 2025 response shape until the 2027 event
const LEGACY_SUMMARY_API_PATH = '/api/tiltify';
const LEGACY_CAMPAIGNS_API_PATH = '/api/campaigns';

// The cause shown for a campaign that supports every cause
const ALL_CAUSES_NAME = 'All The Charities';
const ALL_CAUSES_COLOR = '#e21251'; // Jingle Jam pink

const SNAPSHOT_INTERVAL_MS = 60 * 1000; // Minimum time between persisted snapshots of the live data (KV reads are cached for ~60s)

// Refresh schedule around the event (see tiltify-cache/schedule). Live refreshing uses LIVE_REFRESH_TIME.
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NEAR_EVENT_LEAD_MS = 7 * DAY_MS; // Refreshing starts this long before the event, every NEAR_EVENT_REFRESH_TIME
const LIVE_LEAD_MS = DAY_MS; // Live refreshing starts this long before the event
const LIVE_TAIL_MS = DAY_MS; // Live refreshing carries on this long after the event
const NEAR_EVENT_TAIL_MS = 7 * DAY_MS; // Then refreshing carries on every NEAR_EVENT_REFRESH_TIME for this long
const NEAR_EVENT_REFRESH_TIME = 60; // Refresh interval (seconds) in the week before and after the event
const WIND_DOWN_REFRESH_TIME = 60 * 60; // Refresh interval (seconds) from then until the end of December
const GRAPH_STALE_MS = 10 * 60 * 1000; // A graph point isn't recorded if the event data is older than this
const FACT_DETAILS_TTL_MS = 30 * 1000; // How long the live Tiltify data for a single campaign or team event is reused
const TOP_DONOR_LIMIT = 25; // Number of top donors included for a single campaign or team event
const LATEST_DONATION_LIMIT = 25; // Number of latest donations included for a single campaign or team event

// Time limits for outbound requests. Without them a request that hangs is only ended by the upstream gateway's 504,
// about 60 seconds later, which holds up the whole refresh. A normal refresh takes under a second, every request included.
const TILTIFY_TIMEOUT_MS = 8 * 1000; // Time limit for each Tiltify request (search page or GraphQL query)
const TILTIFY_ATTEMPTS = 2; // Tries for each Tiltify request the refresh needs (search pages and the event's totals): one retry
const OPTIONAL_LOOKUP_TIMEOUT_MS = 5 * 1000; // Time limit for the refresh's optional lookups (Yogscast API, Yogscast user), which have fallbacks

export {
    EVENT_API_PATH,
    CAMPAIGNS_API_PATH,
    CAMPAIGN_API_PATH,
    CAUSES_API_PATH,
    CAUSE_API_PATH,
    TIMELINE_API_PATH,
    REFRESH_API_PATH,
    CHECK_ALARM_PATH,
    DURABLE_OBJECT_NAME,
    LEGACY_SUMMARY_API_PATH,
    LEGACY_CAMPAIGNS_API_PATH,
    ALL_CAUSES_NAME,
    ALL_CAUSES_COLOR,
    SNAPSHOT_INTERVAL_MS,
    NEAR_EVENT_LEAD_MS,
    LIVE_LEAD_MS,
    LIVE_TAIL_MS,
    NEAR_EVENT_TAIL_MS,
    NEAR_EVENT_REFRESH_TIME,
    WIND_DOWN_REFRESH_TIME,
    GRAPH_STALE_MS,
    FACT_DETAILS_TTL_MS,
    TOP_DONOR_LIMIT,
    LATEST_DONATION_LIMIT,
    TILTIFY_TIMEOUT_MS,
    TILTIFY_ATTEMPTS,
    OPTIONAL_LOOKUP_TIMEOUT_MS
 };
