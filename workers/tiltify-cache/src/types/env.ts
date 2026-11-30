export interface Env {
    YEAR: number;
    COLLECTIONS_AVAILABLE: number;
    DOLLAR_OFFSET: number;
    DONATION_DIFFERENCE: number;
    CONVERSION_RATE: number;
    FUNDRAISER_PUBLIC_ID: string;
    ALL_CHARITIES_REGION_ID: string;
    YOGSCAST_USERNAME: string;
    LIVE_REFRESH_TIME: number;
    GRAPH_REFRESH_TIME: number;
    REFRESH_MODE?: string;  // "auto" (or empty) to refresh on the schedule around the event, "live" to always refresh live, or "off" (see tiltify-cache/schedule)
    DEMO_MODE?: string;     // Empty to use Tiltify, or "starting", "running" or "ending" to serve generated demo data (see tiltify-cache/demo)
    ADMIN_TOKEN: string | undefined;
    JINGLE_JAM_DATA: KVNamespace;
    TILTIFY_DATA: DurableObjectNamespace;
    GRAPH_DATA: DurableObjectNamespace;
}
