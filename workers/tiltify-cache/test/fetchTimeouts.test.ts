import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLatestData } from "tiltify-cache/api";
import { OPTIONAL_LOOKUP_TIMEOUT_MS, TILTIFY_ATTEMPTS, TILTIFY_TIMEOUT_MS } from "tiltify-cache/constants";
import { TiltifyData } from "tiltify-cache/do/tiltifyData";
import { ApiResponse } from "tiltify-cache/types/ApiResponse";
import { Env } from "tiltify-cache/types/env";

/*
    Tests for the time limits and retries on the refresh's outbound requests, against a fake Tiltify that can hang.

    Tiltify's search sometimes hangs until a gateway answers 504 about 60 seconds later. Each request must give up
    after its own time limit instead, and a search page or the event's totals must be tried again.

    AbortSignal.timeout is wrapped so each signal records the time limit the code asked for but fires after a few
    milliseconds, so the tests don't wait for the real limits. A hung request only ends when its signal fires,
    so a request sent without a time limit would hang the test.
*/

const EVENT_ID = "event-2026";
const CAUSE_IDS = ["cause-1", "cause-2"];
const FIRES_AFTER_MS = 20;      // How soon each time limit really fires in these tests

type Outcome = "ok" | "hang" | "504";
type Request = { kind: "search" | "fact" | "user" | "yogscast"; page?: number; attempt: number; timeoutMs: number | undefined };

let fundraiserCount = 0;
let eventTotal = 0;
let requests: Request[] = [];
let outcome: (request: Request) => Outcome = () => "ok";
let timeoutOf = new WeakMap<AbortSignal, number>();

// A request that only ends when its signal fires, like one Tiltify never answers
function hang(signal: AbortSignal | null | undefined): Promise<Response> {
    return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
}

// The campaigns are all in the catch-all group (no region), on a single page
function search(body: any) {
    const query = body.queries[0];
    const catchAll = (query.filter[0] as string).includes("NOT region_public_id");
    const total = catchAll ? fundraiserCount : 0;
    const hits = catchAll && query.page === 1
        ? Array.from({ length: fundraiserCount }, (_, i) => ({ id: `fundraiser-${i}`, name: `fundraiser-${i}`, username: `user-${i}`, type: "campaign", region_public_id: null, total_amount_raised: 10 }))
        : [];

    return { results: [{ indexUid: "facts", hits, query: "", processingTimeMs: 0, hitsPerPage: 100, page: query.page, totalPages: total > 0 ? 1 : 0, totalHits: total, requestUid: "" }] };
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = input.toString();
    const body = init?.body ? JSON.parse(init.body as string) : null;

    let kind: Request["kind"];
    if (url === "https://api.tiltify.com/search/multi-search") kind = "search";
    else if (url === "https://api.tiltify.com/" && body.operationName === "get_default_template_fact") kind = "fact";
    else if (url === "https://api.tiltify.com/" && body.operationName === "get_user_by_slug") kind = "user";
    else if (url === "https://jinglejam.yogscast.com/api/total") kind = "yogscast";
    else throw new Error(`Unexpected fetch: ${url}`);

    const page = kind === "search" ? body.queries[0].page : undefined;
    const catchAll = kind === "search" && body.queries[0].filter[0].includes("NOT region_public_id");
    const attempt = requests.filter(r => r.kind === kind && r.page === page && (kind !== "search" || catchAll)).length + 1;
    const request: Request = { kind, page, attempt, timeoutMs: init?.signal ? timeoutOf.get(init.signal) : undefined };
    // Only the catch-all group's requests are recorded (and can fail), so each page has a single attempt count
    if (kind !== "search" || catchAll) {
        requests.push(request);
        const result = outcome(request);
        if (result === "hang") return hang(init?.signal);
        if (result === "504") return new Response("error code: 504", { status: 504 });
    }

    if (kind === "search") return Response.json(search(body));
    if (kind === "fact") return Response.json({ data: { fact: { totalAmountRaised: { currency: "GBP", value: eventTotal.toFixed(2) }, rewards: [{ quantity: 100, remaining: 90 }] } } });
    if (kind === "user") return Response.json({ data: { user: null } });
    return Response.json({ donations: 0 });
}

function createEnv(): Env {
    const kv: Record<string, string> = {
        causes: JSON.stringify(CAUSE_IDS.map(id => ({ id, name: id }))),
        summary: "[]",
    };

    return {
        YEAR: 2026,
        COLLECTIONS_AVAILABLE: 100,
        DOLLAR_OFFSET: 0,
        DONATION_DIFFERENCE: 0,
        CONVERSION_RATE: 1.33,
        FUNDRAISER_PUBLIC_ID: EVENT_ID,
        ALL_CHARITIES_REGION_ID: "region-all",
        YOGSCAST_USERNAME: "yogscast",
        LIVE_REFRESH_TIME: 10,
        REFRESH_MODE: "off",
        GRAPH_REFRESH_TIME: 600,
        DEMO_MODE: "",
        ADMIN_TOKEN: undefined,
        JINGLE_JAM_DATA: {
            get: async (key: string, type?: string) => kv[key] ? (type === "json" ? JSON.parse(kv[key]) : kv[key]) : null,
            put: async () => {},
        } as unknown as KVNamespace,
        TILTIFY_DATA: {} as DurableObjectNamespace,
        GRAPH_DATA: {} as DurableObjectNamespace,
    };
}

const searchesFor = (page: number) => requests.filter(r => r.kind === "search" && r.page === page);

describe("refresh request time limits", () => {
    let consoleError: ReturnType<typeof vi.spyOn>;
    let consoleWarn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        fundraiserCount = 3;
        eventTotal = 30;
        requests = [];
        outcome = () => "ok";
        timeoutOf = new WeakMap();

        const realTimeout = AbortSignal.timeout.bind(AbortSignal);
        vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
            const signal = realTimeout(FIRES_AFTER_MS);
            timeoutOf.set(signal, ms);
            return signal;
        });
        vi.stubGlobal("fetch", vi.fn(fakeFetch));
        consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "log").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("gives every request a time limit well under the upstream's 60 seconds", async () => {
        const data = await getLatestData(createEnv());

        expect(data.campaigns.count).toBe(3);
        expect(requests.length).toBeGreaterThan(0);
        for (const request of requests) {
            expect(request.timeoutMs).toBe(request.kind === "search" || request.kind === "fact" ? TILTIFY_TIMEOUT_MS : OPTIONAL_LOOKUP_TIMEOUT_MS);
        }
        expect(TILTIFY_TIMEOUT_MS).toBeLessThan(10 * 1000);
        expect(consoleWarn).not.toHaveBeenCalled();
        expect(consoleError).not.toHaveBeenCalled();
    });

    it("aborts a hung search page after its time limit and retries it", async () => {
        outcome = request => request.kind === "search" && request.page === 1 && request.attempt === 1 ? "hang" : "ok";

        const data = await getLatestData(createEnv());

        expect(data.raised).toBe(30);
        expect(data.campaigns.count).toBe(3);
        expect(searchesFor(1)).toHaveLength(2);
        expect(consoleWarn).toHaveBeenCalledWith(`Campaign search page 1 failed (attempt 1 of ${TILTIFY_ATTEMPTS}), retrying:`, expect.stringMatching(/abort|time/i));
        expect(consoleError).not.toHaveBeenCalled();
    });

    it("retries a search page that fails with a gateway error", async () => {
        outcome = request => request.kind === "search" && request.page === 1 && request.attempt === 1 ? "504" : "ok";

        const data = await getLatestData(createEnv());

        expect(data.campaigns.count).toBe(3);
        expect(searchesFor(1)).toHaveLength(2);
        expect(consoleWarn).toHaveBeenCalledWith(`Campaign search page 1 failed (attempt 1 of ${TILTIFY_ATTEMPTS}), retrying:`, "Tiltify search returned 504");
        expect(consoleError).not.toHaveBeenCalled();
    });

    it("retries the event's totals when they hang", async () => {
        outcome = request => request.kind === "fact" && request.attempt === 1 ? "hang" : "ok";

        const data = await getLatestData(createEnv());

        expect(data.raised).toBe(30);
        expect(data.campaigns.count).toBe(3);
        expect(requests.filter(r => r.kind === "fact")).toHaveLength(2);
        expect(consoleError).not.toHaveBeenCalled();
    });

    it("falls back without retrying when an optional lookup hangs", async () => {
        outcome = request => request.kind === "yogscast" || request.kind === "user" ? "hang" : "ok";

        const data = await getLatestData(createEnv());

        expect(data.raised).toBe(30);
        expect(data.campaigns.count).toBe(3);
        expect(data.donations).toBe(data.collections.redeemed);
        expect(data.dollarConversionRate).toBe(1.33);
        expect(requests.filter(r => r.kind === "yogscast" || r.kind === "user")).toHaveLength(2);
        expect(consoleError).not.toHaveBeenCalled();
    });

    it("gives up on the campaigns after every attempt at a search page fails, without failing the refresh", async () => {
        outcome = request => request.kind === "search" && request.page === 1 ? "hang" : "ok";

        const data = await getLatestData(createEnv());

        // The totals still load, and no campaigns tells TiltifyData to keep its previous campaign list
        expect(data.raised).toBe(30);
        expect(data.campaigns.count).toBe(0);
        expect(searchesFor(1)).toHaveLength(TILTIFY_ATTEMPTS);
        expect(consoleError).toHaveBeenCalledTimes(1);
    });

    it("keeps the previous campaigns when the search keeps hanging, refreshing the totals", async () => {
        const previous: ApiResponse = {
            ...(await getLatestData(createEnv())),
            date: new Date("2026-12-01T18:00:00.000Z"),
        };
        expect(previous.campaigns.count).toBe(3);

        const storage = {
            get: async (key: string) => key === "tiltify-data-2026" ? structuredClone(previous) : undefined,
            put: async () => {},
            delete: async () => {},
            getAlarm: async () => null,
            setAlarm: () => {},
        };
        let ready: Promise<unknown> = Promise.resolve();
        const state = { storage, blockConcurrencyWhile: (fn: () => Promise<unknown>) => (ready = fn()) };
        const tiltifyData = new TiltifyData(state as unknown as DurableObjectState, createEnv());
        await ready;

        requests = [];
        eventTotal = 50;
        outcome = request => request.kind === "search" && request.page === 1 ? "hang" : "ok";

        await tiltifyData.alarm();

        const summary = (tiltifyData as unknown as { summary: ApiResponse }).summary;
        expect(summary.raised).toBe(50);
        expect(summary.campaigns.count).toBe(3);
        expect(summary.campaigns.list.map(campaign => campaign.id)).toEqual(previous.campaigns.list.map(campaign => campaign.id));
        expect(searchesFor(1)).toHaveLength(TILTIFY_ATTEMPTS);
        expect(console.log).toHaveBeenCalledWith("Campaigns failed to load... Keeping old data");
    });
});
