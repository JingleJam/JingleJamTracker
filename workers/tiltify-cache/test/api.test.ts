import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLatestData } from "tiltify-cache/api";
import { TiltifyData } from "tiltify-cache/do/tiltifyData";
import { getEventResponse, getLegacySummary } from "tiltify-cache/responses";
import { ApiResponse } from "tiltify-cache/types/ApiResponse";
import { SharedHold } from "tiltify-cache/types/SharedHold";
import { Env } from "tiltify-cache/types/env";
import { TiltifyMultiSearchCampaign } from "tiltify-cache/types/tiltify/TiltifyMultiSearchCampaign";
import causes2025 from "./fixtures/causes-2025.json";
import fundraisers2025 from "./fixtures/fundraisers-2025.json";

/*
    Tests for getLatestData against a fake Tiltify.

    The fake search behaves like Tiltify's real search (Meilisearch): it applies the same filter syntax the
    tracker sends, pages results, and returns at most 1000 results per query (maxTotalHits).
*/

const EVENT_ID = "event-2026";
const ALL_CHARITIES_REGION_ID = "region-all";
const CAUSE_IDS = ["cause-1", "cause-2", "cause-3", "cause-4", "cause-5", "cause-6", "cause-7", "cause-8"];
const SEARCH_LIMIT = 1000;

let fundraisers: TiltifyMultiSearchCampaign[] = [];
let eventTotal = 0;
let eventDirect = 0;            // Donations made straight to the event, Tiltify's `amountRaised` for the event
let searchFilters: string[] = [];
let nextId = 0;
let yogscastDown = false;       // The Yogscast API answers with an HTML error page, as it does outside the event
let yogscastUserDown = false;   // Tiltify's user lookup fails

// Build a search hit, with defaults for a published campaign in this year's event. Like Tiltify's search, a fundraiser's
// own amount (amount_raised) is its total unless it has supporting campaigns, so tests only give both when they differ.
function fundraiser(overrides: Partial<TiltifyMultiSearchCampaign> = {}): TiltifyMultiSearchCampaign {
    const id = `fundraiser-${nextId++}`;
    return {
        id,
        name: id,
        username: `user-${id}`,
        url: `https://tiltify.com/@user-${id}/${id}`,
        type: "campaign",
        status: "published",
        public: true,
        live: false,
        fundraising_event_public_id: EVENT_ID,
        region_public_id: null,
        team_event_public_id: null,
        team_public_id: null,
        amount_raised: overrides.total_amount_raised ?? 0,
        total_amount_raised: 0,
        goal: 0,
        match_count: 0,
        ...overrides,
    } as TiltifyMultiSearchCampaign;
}

// Evaluate one filter clause the way Meilisearch does. Throws on syntax the fake doesn't know, so tests fail loudly.
function matchesClause(hit: TiltifyMultiSearchCampaign, clause: string): boolean {
    const record = hit as unknown as Record<string, unknown>;

    let match = clause.match(/^(NOT )?(\w+) IN \[(.*)\]$/);
    if (match) {
        const values = match[3].split(",").map(value => value.trim());
        const isIn = values.includes(String(record[match[2]]));
        return match[1] ? !isIn : isIn;
    }

    match = clause.match(/^(\w+) = (.+)$/);
    if (match) {
        return String(record[match[1]]) === match[2];
    }

    throw new Error(`Fake search doesn't support filter clause: ${clause}`);
}

function search(body: any) {
    const query = body.queries[0];
    const filter: string = query.filter[0];
    searchFilters.push(filter);

    const matches = fundraisers
        .filter(hit => filter.split(" AND ").every(clause => matchesClause(hit, clause)))
        .slice(0, SEARCH_LIMIT);

    const totalPages = Math.ceil(matches.length / query.hitsPerPage);
    const hits = query.page >= 1 ? matches.slice((query.page - 1) * query.hitsPerPage, query.page * query.hitsPerPage) : [];

    return {
        results: [{
            indexUid: query.indexUid,
            hits,
            query: "",
            processingTimeMs: 0,
            hitsPerPage: query.hitsPerPage,
            page: query.page,
            totalPages,
            totalHits: matches.length,
            requestUid: "",
        }],
    };
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = input.toString();
    const body = init?.body ? JSON.parse(init.body as string) : null;

    if (url === "https://api.tiltify.com/search/multi-search") {
        return Response.json(search(body));
    }

    if (url === "https://api.tiltify.com/" && body.operationName === "get_default_template_fact") {
        return Response.json({
            data: {
                fact: {
                    amountRaised: { currency: "GBP", value: eventDirect.toFixed(2) },
                    totalAmountRaised: { currency: "GBP", value: eventTotal.toFixed(2) },
                    rewards: [{ quantity: 100, remaining: 100 }],
                },
            },
        });
    }

    if (url === "https://api.tiltify.com/" && body.operationName === "get_user_by_slug") {
        if (yogscastUserDown) {
            return new Response("Internal Server Error", { status: 500 });
        }
        return Response.json({ data: { user: null } });
    }

    if (url === "https://jinglejam.yogscast.com/api/total") {
        if (yogscastDown) {
            return new Response("<!DOCTYPE html><html><head><title>The Yogscast</title></head></html>", { status: 503, headers: { "content-type": "text/html" } });
        }
        return Response.json({ donations: 0 });
    }

    throw new Error(`Unexpected fetch: ${url}`);
}

// overrides: manual adjustments to add to causes, by cause id
function createEnv(overrides: Record<string, number> = {}): Env {
    const kv: Record<string, string> = {
        causes: JSON.stringify(CAUSE_IDS.map(id => ({ id, name: id, override: overrides[id] }))),
        summary: "[]",
    };

    return {
        YEAR: 2026,
        COLLECTIONS_AVAILABLE: 100,
        DOLLAR_OFFSET: 0,
        DONATION_DIFFERENCE: 0,
        CONVERSION_RATE: 1.33,
        FUNDRAISER_PUBLIC_ID: EVENT_ID,
        ALL_CHARITIES_REGION_ID,
        YOGSCAST_USERNAME: "yogscast",
        LIVE_REFRESH_TIME: 10,
        REFRESH_MODE: "off",
        GRAPH_REFRESH_TIME: 600,
        DEMO_MODE: "",
        ADMIN_TOKEN: undefined,
        JINGLE_JAM_DATA: { get: async (key: string) => kv[key] ?? null, put: async () => {} } as unknown as KVNamespace,
        TILTIFY_DATA: {} as DurableObjectNamespace,
        GRAPH_DATA: {} as DurableObjectNamespace,
    };
}

function raisedByCause(data: Awaited<ReturnType<typeof getLatestData>>): Record<string, number> {
    return Object.fromEntries(data.causes.map(cause => [cause.id, cause.raised]));
}

function expectNoCauseWentDown(before: ApiResponse, after: ApiResponse) {
    const raisedBefore = raisedByCause(before);
    for (const [id, raised] of Object.entries(raisedByCause(after))) {
        expect(raised, id).toBeGreaterThanOrEqual(raisedBefore[id]);
    }
}

// The amount the tracker should count for these fundraisers: each one's own donations, without its supporting campaigns
function totalOf(hits: TiltifyMultiSearchCampaign[]): number {
    return hits.reduce((sum, hit) => sum + hit.amount_raised, 0);
}

// A donation to a fundraiser without supporting campaigns reaching the search
function donate(hit: TiltifyMultiSearchCampaign, amount: number) {
    hit.amount_raised += amount;
    hit.total_amount_raised += amount;
}

describe("getLatestData", () => {
    let consoleError: ReturnType<typeof vi.spyOn>;
    let consoleWarn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        fundraisers = [];
        eventTotal = 0;
        eventDirect = 0;
        searchFilters = [];
        nextId = 0;
        yogscastDown = false;
        yogscastUserDown = false;
        vi.stubGlobal("fetch", vi.fn(fakeFetch));
        consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
        // getSummaryData catches and logs errors, so an unexpected error would otherwise go unnoticed
        expect(consoleError).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    describe("optional lookups", () => {
        it("still refreshes when the Yogscast API or user lookup is down, using their fallbacks", async () => {
            for (const [api, user] of [[true, false], [false, true], [true, true]]) {
                yogscastDown = api;
                yogscastUserDown = user;
                fundraisers = [fundraiser({ total_amount_raised: 600 })];
                eventTotal = 600;

                const data = await getLatestData(createEnv());

                expect(data.raised).toBe(600);
                expect(data.campaigns.count).toBe(1);
                expect(data.donations).toBe(data.collections.redeemed);
                expect(data.dollarConversionRate).toBe(1.33);
            }
            expect(consoleWarn).toHaveBeenCalledWith("Yogscast API lookup failed, using its fallback:", "Yogscast API returned 503");
        });
    });

    describe("campaign search", () => {
        it("splits the search into both halves of the causes plus a catch-all", async () => {
            await getLatestData(createEnv());

            const groupFilters = [...new Set(searchFilters)];
            const base = `fundraising_event_public_id = ${EVENT_ID} AND status IN [published, retired]`;
            expect(groupFilters.sort()).toEqual([
                `${base} AND NOT region_public_id IN [${CAUSE_IDS.join(", ")}]`,
                `${base} AND region_public_id IN [${CAUSE_IDS.slice(0, 4).join(", ")}]`,
                `${base} AND region_public_id IN [${CAUSE_IDS.slice(4).join(", ")}]`,
            ].sort());
        });

        it("returns every fundraiser once when there are more than 1000 in total", async () => {
            for (let i = 0; i < 700; i++) fundraisers.push(fundraiser({ region_public_id: CAUSE_IDS[i % 4], total_amount_raised: 1 }));
            for (let i = 0; i < 500; i++) fundraisers.push(fundraiser({ region_public_id: CAUSE_IDS[4 + (i % 4)], total_amount_raised: 1 }));
            for (let i = 0; i < 300; i++) fundraisers.push(fundraiser({ region_public_id: null, total_amount_raised: 1 }));
            eventTotal = 1500;

            const data = await getLatestData(createEnv());

            const ids = data.campaigns.list.map(campaign => campaign.id);
            expect(ids).toHaveLength(1500);
            expect(new Set(ids).size).toBe(1500);
            expect(consoleWarn).not.toHaveBeenCalled();
        });

        it("warns when one group reaches the 1000 result limit", async () => {
            for (let i = 0; i < 1200; i++) fundraisers.push(fundraiser({ region_public_id: "cause-1", total_amount_raised: 1 }));
            eventTotal = 1200;

            const data = await getLatestData(createEnv());

            expect(data.campaigns.count).toBe(SEARCH_LIMIT);
            expect(consoleWarn).toHaveBeenCalledTimes(1);
            expect(consoleWarn.mock.calls[0][0]).toContain("cause-1");
        });

        it("includes retired fundraisers, including team events that are no longer public", async () => {
            const published = fundraiser({ status: "published" });
            const retiredCampaign = fundraiser({ status: "retired", public: true });
            const retiredTeamEvent = fundraiser({ type: "team_event", status: "retired", public: false });
            fundraisers.push(published, retiredCampaign, retiredTeamEvent);

            const data = await getLatestData(createEnv());

            expect(data.campaigns.list.map(campaign => campaign.id).sort())
                .toEqual([published.id, retiredCampaign.id, retiredTeamEvent.id].sort());
        });

        it("leaves out deleted and unpublished fundraisers", async () => {
            const kept = fundraiser({ total_amount_raised: 50 });
            fundraisers.push(
                kept,
                fundraiser({ status: "deleted", public: false, total_amount_raised: 50 }),
                fundraiser({ status: "unpublished", public: false, total_amount_raised: 50 }),
            );
            eventTotal = 50;

            const data = await getLatestData(createEnv());

            expect(data.campaigns.list.map(campaign => campaign.id)).toEqual([kept.id]);
        });

        it("leaves out fundraisers from other events", async () => {
            const kept = fundraiser();
            fundraisers.push(kept, fundraiser({ fundraising_event_public_id: "event-2025" }));

            const data = await getLatestData(createEnv());

            expect(data.campaigns.list.map(campaign => campaign.id)).toEqual([kept.id]);
        });

        it("types every fundraiser as a campaign or a team event, counting auction houses as campaigns", async () => {
            const teamEvent = fundraiser({ type: "team_event", total_amount_raised: 30 });
            const auctionHouse = fundraiser({ type: "auction_house", total_amount_raised: 20 });
            const plain = fundraiser({ total_amount_raised: 10 });
            fundraisers.push(teamEvent, auctionHouse, plain);

            const data = await getLatestData(createEnv());

            expect(data.campaigns.list.map(campaign => [campaign.id, campaign.type])).toEqual([
                [teamEvent.id, "team_event"],
                [auctionHouse.id, "campaign"],
                [plain.id, "campaign"],
            ]);
        });
    });

    describe("cause totals", () => {
        it("counts a campaign towards the cause it picked", async () => {
            fundraisers.push(fundraiser({ region_public_id: "cause-3", total_amount_raised: 250 }));
            eventTotal = 250;

            const raised = raisedByCause(await getLatestData(createEnv()));

            expect(raised["cause-3"]).toBe(250);
            expect(raised["cause-1"]).toBe(0);
        });

        it("counts a team event's direct donations towards its cause and supporting campaigns towards theirs", async () => {
            const teamEvent = fundraiser({ type: "team_event", region_public_id: "cause-1", amount_raised: 100, total_amount_raised: 400 });
            fundraisers.push(
                teamEvent,
                fundraiser({ region_public_id: "cause-2", team_event_public_id: teamEvent.id, total_amount_raised: 300 }),
            );
            eventTotal = 400;

            const raised = raisedByCause(await getLatestData(createEnv()));

            expect(raised["cause-1"]).toBe(100);
            expect(raised["cause-2"]).toBe(300);
            expect(raised["cause-3"]).toBe(0);
        });

        it("includes the team event's details on its supporting campaigns", async () => {
            const teamEvent = fundraiser({
                type: "team_event",
                name: "The Big Relay",
                url: "https://tiltify.com/+the-team/the-big-relay",
                fact_avatar: { src: "https://example.com/relay.png" } as TiltifyMultiSearchCampaign["fact_avatar"],
            });
            const supporting = fundraiser({ team_event_public_id: teamEvent.id });
            const other = fundraiser({ team_event_public_id: "team-event-not-in-this-event" });
            fundraisers.push(teamEvent, supporting, other);

            const list = (await getLatestData(createEnv())).campaigns.list;

            expect(list.find(campaign => campaign.id === supporting.id)?.teamEvent).toEqual({
                id: teamEvent.id,
                name: "The Big Relay",
                slug: "the-big-relay",
                avatar: "https://example.com/relay.png",
                url: "https://tiltify.com/+the-team/the-big-relay",
            });
            expect(list.find(campaign => campaign.id === other.id)?.teamEvent).toBeNull();
            expect(list.find(campaign => campaign.id === teamEvent.id)?.teamEvent).toBeNull();
        });

        it.each([
            ["the All The Charities region", ALL_CHARITIES_REGION_ID],
            ["no region", null],
            ["a region that isn't one of this year's causes", "region-from-last-year"],
        ])("splits a campaign with %s evenly across every cause", async (_, regionId) => {
            fundraisers.push(fundraiser({ region_public_id: regionId, total_amount_raised: 80 }));
            eventTotal = 80;

            const raised = raisedByCause(await getLatestData(createEnv()));

            for (const id of CAUSE_IDS) {
                expect(raised[id]).toBe(10);
            }
        });

        it("splits donations made directly to the event evenly across every cause", async () => {
            fundraisers.push(fundraiser({ region_public_id: "cause-1", total_amount_raised: 200 }));
            eventDirect = 800;
            eventTotal = 1000;

            const raised = raisedByCause(await getLatestData(createEnv()));

            expect(raised["cause-1"]).toBe(300);
            expect(raised["cause-2"]).toBe(100);
        });

        it("moves donations made directly to the event to a cause with a manual adjustment", async () => {
            fundraisers.push(fundraiser({ region_public_id: "cause-1", total_amount_raised: 200 }));
            eventDirect = 800;
            eventTotal = 1000;

            const data = await getLatestData(createEnv({ "cause-2": 800 }));
            const raised = raisedByCause(data);

            expect(raised["cause-1"]).toBe(200);
            expect(raised["cause-2"]).toBe(800);
            expect(raised["cause-3"]).toBe(0);
            expect(data.causes.reduce((sum, cause) => sum + cause.raised, 0)).toBeCloseTo(eventTotal, 2);
        });

        it("splits money the search hasn't caught up with yet evenly across every cause", async () => {
            // The event total is £800 ahead of the search, and nothing was donated to the event itself
            fundraisers.push(fundraiser({ region_public_id: "cause-1", total_amount_raised: 200 }));
            eventTotal = 1000;

            const raised = raisedByCause(await getLatestData(createEnv()));

            expect(raised["cause-1"]).toBe(300);
            expect(raised["cause-2"]).toBe(100);
        });

        it("counts a campaign's supporting campaigns once, towards their own causes", async () => {
            // A team's normal campaign (not a team event) with supporting campaigns in other causes, as seen live in 2026.
            // Its total includes them; its own amount doesn't.
            const parent = fundraiser({ region_public_id: "cause-1", team_public_id: "team-1", amount_raised: 100, total_amount_raised: 480 });
            const supporting = [
                fundraiser({ region_public_id: "cause-2", campaign_fact_public_id: parent.id, total_amount_raised: 220 }),
                fundraiser({ region_public_id: "cause-3", campaign_fact_public_id: parent.id, total_amount_raised: 80 }),
                fundraiser({ region_public_id: ALL_CHARITIES_REGION_ID, campaign_fact_public_id: parent.id, total_amount_raised: 80 }),
            ];
            fundraisers.push(parent, ...supporting);
            eventTotal = 480;

            const data = await getLatestData(createEnv());
            const raised = raisedByCause(data);

            expect(raised["cause-1"]).toBe(110);    // Only the parent's own £100, plus its share of the £80 for every cause
            expect(raised["cause-2"]).toBe(230);
            expect(raised["cause-3"]).toBe(90);
            expect(raised["cause-4"]).toBe(10);
            expect(data.causes.find(cause => cause.id === "cause-1")?.raisedDirect).toBe(100);
            expect(data.causes.reduce((sum, cause) => sum + cause.raised, 0)).toBeCloseTo(eventTotal, 2);

            // Each campaign still shows its whole total, as Tiltify does
            const list = data.campaigns.list;
            expect(list.find(campaign => campaign.id === parent.id)?.raised).toBe(480);
            expect(list.find(campaign => campaign.id === supporting[0].id)?.raised).toBe(220);
            expect(list.find(campaign => campaign.id === parent.id)?.causeId).toBe("cause-1");
            expect(data.causes.find(cause => cause.id === "cause-1")?.campaigns).toBe(1);
        });

        it("shares the event's own donations even when other campaigns' supporting campaigns would have hidden them", async () => {
            // Before, a campaign with supporting campaigns was counted with its whole total, so its supporting campaigns were
            // counted twice. The event total minus the fundraisers then came out below 0 and was taken as no direct donations.
            const parent = fundraiser({ region_public_id: "cause-1", amount_raised: 0, total_amount_raised: 1000 });
            fundraisers.push(parent, fundraiser({ region_public_id: "cause-2", campaign_fact_public_id: parent.id, total_amount_raised: 1000 }));
            eventDirect = 400;
            eventTotal = 1400;

            const raised = raisedByCause(await getLatestData(createEnv()));

            expect(raised["cause-1"]).toBe(50);
            expect(raised["cause-2"]).toBe(1050);
            expect(raised["cause-3"]).toBe(50);
        });

        it("adds up to the event total without counting any money twice", async () => {
            const teamEvent = fundraiser({ type: "team_event", region_public_id: ALL_CHARITIES_REGION_ID, amount_raised: 1200, total_amount_raised: 2000 });
            fundraisers.push(
                teamEvent,
                fundraiser({ region_public_id: "cause-4", team_event_public_id: teamEvent.id, total_amount_raised: 500 }),
                fundraiser({ region_public_id: null, team_event_public_id: teamEvent.id, total_amount_raised: 300 }),
                fundraiser({ region_public_id: "cause-7", total_amount_raised: 640 }),
                fundraiser({ region_public_id: "cause-1", total_amount_raised: 160 }),
            );
            // Fundraisers plus 400 donated directly to the event
            eventDirect = 400;
            eventTotal = totalOf(fundraisers) + 400;

            const data = await getLatestData(createEnv());
            const causeSum = data.causes.reduce((sum, cause) => sum + cause.raised, 0);

            expect(data.raised).toBe(eventTotal);
            expect(causeSum).toBeCloseTo(eventTotal, 2);
        });

        it("doesn't drift above the event total when many campaigns are split across every cause", async () => {
            // £35 / 8 causes = £4.375, which used to be rounded up to £4.38 per campaign: 4p too much each time
            for (let i = 0; i < 30; i++) fundraisers.push(fundraiser({ region_public_id: ALL_CHARITIES_REGION_ID, total_amount_raised: 35 }));
            fundraisers.push(fundraiser({ region_public_id: "cause-1", total_amount_raised: 120.5 }));
            // Fundraisers plus 100 donated directly to the event
            eventDirect = 100;
            eventTotal = totalOf(fundraisers) + 100;

            const event = getEventResponse(await getLatestData(createEnv()), "https://example.com");
            const causeSum = event.causes.reduce((sum, cause) => sum + cause.raised, 0);
            const causeSharedSum = event.causes.reduce((sum, cause) => sum + cause.raisedBreakdown.shared, 0);
            const causeDirectSum = event.causes.reduce((sum, cause) => sum + cause.raisedBreakdown.direct, 0);

            // Each cause is rounded to the penny once, so the 8 can differ from the event by at most 4p
            expect(Math.abs(causeSum - event.raised)).toBeLessThanOrEqual(0.04 + 1e-9);
            expect(Math.abs(causeSharedSum - event.raisedBreakdown.shared)).toBeLessThanOrEqual(0.04 + 1e-9);
            expect(causeDirectSum).toBeCloseTo(event.raisedBreakdown.direct, 2);
        });

        it("records the part of each cause's total given to it directly", async () => {
            fundraisers.push(
                fundraiser({ region_public_id: "cause-1", total_amount_raised: 300 }),
                fundraiser({ region_public_id: ALL_CHARITIES_REGION_ID, total_amount_raised: 80 }),
            );
            // Fundraisers plus 160 donated directly to the event
            eventDirect = 160;
            eventTotal = 540;

            const causes = (await getLatestData(createEnv())).causes;

            expect(causes.find(cause => cause.id === "cause-1")).toMatchObject({ raised: 330, raisedDirect: 300 });
            expect(causes.find(cause => cause.id === "cause-2")).toMatchObject({ raised: 30, raisedDirect: 0 });
        });

        it("counts a manual adjustment as given directly to its cause", async () => {
            fundraisers.push(fundraiser({ region_public_id: ALL_CHARITIES_REGION_ID, total_amount_raised: 800 }));
            eventTotal = 800;

            const causes = (await getLatestData(createEnv({ "cause-1": 80 }))).causes;

            expect(causes.find(cause => cause.id === "cause-1")).toMatchObject({ raised: 170, raisedDirect: 80 });
            expect(causes.find(cause => cause.id === "cause-2")).toMatchObject({ raised: 90, raisedDirect: 0 });
        });

        it("breaks down a team event's total into its own donations and its supporting campaigns'", async () => {
            const teamEvent = fundraiser({ type: "team_event", region_public_id: "cause-1", amount_raised: 100, total_amount_raised: 400 });
            const supporting = fundraiser({ region_public_id: "cause-2", team_event_public_id: teamEvent.id, total_amount_raised: 300 });
            fundraisers.push(teamEvent, supporting);
            eventTotal = 400;

            const list = (await getLatestData(createEnv())).campaigns.list;

            expect(list.find(campaign => campaign.id === teamEvent.id)?.raisedBreakdown).toEqual({ teamEvent: 100, campaigns: 300 });
            expect(list.find(campaign => campaign.id === supporting.id)).not.toHaveProperty("raisedBreakdown");
        });
    });

    // Tiltify's campaign search and its event total update at different times. These start from:
    // cause-1 £1000, cause-2 £2000, £800 split across every cause, and £400 in the event total that isn't in any fundraiser,
    // so every cause's shared money is (800 + 400) / 8 = £150. The £400 is either donated directly to the event (Tiltify's
    // own amount for the event) or money the search hasn't caught up with yet (some search entries stay behind for hours).
    describe.each([
        ["donated directly to the event", 400],
        ["that the search hasn't caught up with", 0],
    ])("shared money between refreshes, with £400 %s", (_, direct) => {
        let cause1: TiltifyMultiSearchCampaign;
        let cause2: TiltifyMultiSearchCampaign;

        beforeEach(() => {
            cause1 = fundraiser({ region_public_id: "cause-1", total_amount_raised: 1000 });
            cause2 = fundraiser({ region_public_id: "cause-2", total_amount_raised: 2000 });
            fundraisers.push(cause1, cause2, fundraiser({ region_public_id: ALL_CHARITIES_REGION_ID, total_amount_raised: 800 }));
            eventDirect = direct;
            eventTotal = 4200;
        });

        // The money that isn't in any fundraiser changes, e.g. £80 of it is refunded
        function changeUnattributed(amount: number) {
            eventTotal += amount;
            if (direct) {
                eventDirect += amount;
            }
        }

        // A refresh that carries on from the previous one, as TiltifyData does
        const refresh = (previous: ApiResponse | null, env = createEnv()) => getLatestData(env, previous?.sharedHold);
        const causeSum = (data: ApiResponse) => data.causes.reduce((sum, cause) => sum + cause.raised, 0);

        it("doesn't lower any cause when the search is ahead of the event total", async () => {
            const first = await refresh(null);
            expect(raisedByCause(first)["cause-3"]).toBe(150);

            // As seen live: the event total went up £105, but the search had already gone up £135
            // (cause-1 +£65, cause-2 +£70), so the event total minus the campaigns went down £30 for one refresh
            donate(cause1, 65);
            donate(cause2, 70);
            eventTotal += 105;
            const second = await refresh(first);
            const raised = raisedByCause(second);

            expectNoCauseWentDown(first, second);
            expect(raised["cause-1"]).toBe(1215);
            expect(raised["cause-2"]).toBe(2220);
            expect(raised["cause-3"]).toBe(150);   // £146.25 without the hold

            // For this refresh the causes add up to £30 more than the event total, which comes straight from Tiltify.
            // The event's own breakdown still adds up to its total.
            const event = getEventResponse(second, "https://example.com");
            expect(event.raised).toBe(4305);
            expect(causeSum(second)).toBeCloseTo(4335, 2);
            expect(event.raisedBreakdown.direct + event.raisedBreakdown.shared).toBeCloseTo(event.raised, 2);

            // The hold is internal, never in a response
            expect(JSON.stringify(event)).not.toContain("sharedHold");
            expect(JSON.stringify(getLegacySummary(second, "https://example.com"))).not.toContain("sharedHold");
        });

        it("adds up to the event total again once it catches up with the search", async () => {
            const first = await refresh(null);
            donate(cause1, 65);
            donate(cause2, 70);
            eventTotal += 105;
            const second = await refresh(first);

            eventTotal += 30;
            const third = await refresh(second);
            const raised = raisedByCause(third);

            expectNoCauseWentDown(second, third);
            expect(raised["cause-1"]).toBe(1215);
            expect(raised["cause-2"]).toBe(2220);
            expect(raised["cause-3"]).toBe(150);
            expect(third.raised).toBe(4335);
            expect(causeSum(third)).toBeCloseTo(third.raised, 2);

            // And stays there
            let latest = third;
            for (let i = 0; i < 8; i++) {
                const next = await refresh(latest);
                expectNoCauseWentDown(latest, next);
                expect(causeSum(next)).toBeCloseTo(next.raised, 2);
                latest = next;
            }
        });

        it("doesn't share out money the event total has but the search hasn't caught up with yet", async () => {
            const first = await refresh(null);

            // A £5000 donation to cause-1's campaign reaches the event total a refresh before the search
            eventTotal += 5000;
            const second = await refresh(first);
            expect(raisedByCause(second)).toEqual(raisedByCause(first));   // Without this every cause would get £625 of it for one refresh

            donate(cause1, 5000);
            const third = await refresh(second);
            const raised = raisedByCause(third);

            expectNoCauseWentDown(second, third);
            expect(raised["cause-1"]).toBe(6150);
            expect(raised["cause-3"]).toBe(150);
            expect(causeSum(third)).toBeCloseTo(third.raised, 2);
        });

        it("accepts a lower amount once it has lasted 9 refreshes in a row, like a refund", async () => {
            let latest = await refresh(null);

            // £80 of it is refunded
            changeUnattributed(-80);
            for (let i = 1; i <= 8; i++) {
                latest = await refresh(latest);
                expect(raisedByCause(latest)["cause-3"], `refresh ${i}`).toBe(150);
            }

            latest = await refresh(latest);
            expect(raisedByCause(latest)["cause-3"]).toBe(140);
            expect(causeSum(latest)).toBeCloseTo(eventTotal, 2);
        });

        it("starts again with the shared money after a refresh that ended up higher again", async () => {
            let latest = await refresh(null);

            // Lower for 5 refreshes, then back up (the lowest recent amount is still the lower one for 3 more refreshes):
            // the count of lower refreshes starts again, so 8 more lower refreshes don't lower the causes
            changeUnattributed(-80);
            for (let i = 0; i < 5; i++) latest = await refresh(latest);
            changeUnattributed(80);
            for (let i = 0; i < 4; i++) latest = await refresh(latest);
            changeUnattributed(-80);
            for (let i = 0; i < 8; i++) {
                latest = await refresh(latest);
                expect(raisedByCause(latest)["cause-3"]).toBe(150);
                expect(latest.sharedHold!.lowerRefreshes).toBe(i + 1);
            }
        });

        it("starts again for another year or event", async () => {
            // A hold with much more shared money than now
            const hold = { ...(await refresh(null)).sharedHold!, pool: 99999 };
            expect(raisedByCause(await getLatestData(createEnv(), hold))["cause-3"]).toBe(12499.88);

            for (const other of [{ ...hold, year: 2025 }, { ...hold, fundraiserId: "event-2025" }]) {
                const data = await getLatestData(createEnv(), other);
                expect(raisedByCause(data)["cause-3"]).toBe(150);
                expect(data.sharedHold).toMatchObject({ year: 2026, fundraiserId: EVENT_ID, pool: 1200, recentUnattributed: [400], lowerRefreshes: 0 });
            }
        });

        it("carries on from the snapshot's held amount after a cold start", async () => {
            vi.spyOn(console, "log").mockImplementation(() => {});
            const snapshot: ApiResponse = { ...(await refresh(null)), date: new Date("2026-12-01T20:05:01.000Z") };

            const storage = {
                get: async (key: string) => key === "tiltify-data-2026" ? structuredClone(snapshot) : undefined,
                put: async () => {},
                delete: async () => {},
                getAlarm: async () => null,
                setAlarm: () => {},
            };
            let ready: Promise<unknown> = Promise.resolve();
            const state = { storage, blockConcurrencyWhile: (fn: () => Promise<unknown>) => (ready = fn()) };
            const tiltifyData = new TiltifyData(state as unknown as DurableObjectState, createEnv());
            await ready;

            // The first refresh after the cold start has the search ahead of the event total, and £80 less that isn't in any fundraiser
            donate(cause1, 65);
            donate(cause2, 70);
            eventTotal += 105;
            changeUnattributed(-80);
            await tiltifyData.alarm();

            const summary = (tiltifyData as unknown as { summary: ApiResponse }).summary;
            expectNoCauseWentDown(snapshot, summary);
            expect(raisedByCause(summary)["cause-3"]).toBe(150);
            expect(summary.sharedHold).toMatchObject({ pool: snapshot.sharedHold!.pool, lowerRefreshes: 1 });
        });
    });

    describe("search lag", () => {
        const refresh = (previous: ApiResponse | null) => getLatestData(createEnv(), previous?.sharedHold);
        const causeSum = (data: ApiResponse) => data.causes.reduce((sum, cause) => sum + cause.raised, 0);

        it("never takes money the search is ahead by out of the event's own donations", async () => {
            const cause1 = fundraiser({ region_public_id: "cause-1", total_amount_raised: 1000 });
            fundraisers.push(cause1);
            eventDirect = 800;
            eventTotal = 1800;
            let latest = await refresh(null);
            expect(raisedByCause(latest)["cause-2"]).toBe(100);

            // The search has £40 the event total doesn't have yet, for longer than the hold lasts
            donate(cause1, 40);
            for (let i = 0; i < 12; i++) {
                const next = await refresh(latest);
                expectNoCauseWentDown(latest, next);
                expect(raisedByCause(next)["cause-2"]).toBe(100);
                expect(next.sharedHold).toMatchObject({ recentUnattributed: expect.arrayContaining([800]), lowerRefreshes: 0 });
                latest = next;
            }
            expect(causeSum(latest)).toBeCloseTo(eventTotal + 40, 2);

            // Once the event total catches up the causes add up to it again
            eventTotal += 40;
            latest = await refresh(latest);
            expect(causeSum(latest)).toBeCloseTo(eventTotal, 2);
        });

        it("carries on from a hold saved before the event's own donations were read", async () => {
            // A snapshot from before this change has `recentEventDirect` (the event total minus every fundraiser's whole total)
            // and no `recentUnattributed`. Its pool is kept if it's higher, and the new amounts start from this refresh.
            fundraisers.push(fundraiser({ region_public_id: "cause-1", total_amount_raised: 1000 }));
            eventTotal = 1400;
            const oldHold = { year: 2026, fundraiserId: EVENT_ID, recentEventDirect: [300], pool: 300, lowerRefreshes: 0 } as unknown as SharedHold;

            const data = await getLatestData(createEnv(), oldHold);

            expect(raisedByCause(data)["cause-2"]).toBe(50);
            expect(data.sharedHold).toMatchObject({ recentUnattributed: [400], pool: 400, lowerRefreshes: 0 });
        });

        it("doesn't lower any cause while donations reach the search a few refreshes after the event total", async () => {
            // Like the live event: a big all-causes campaign and campaigns for two causes, £400 donated directly to the event,
            // each donation reaching the search 1 to 3 refreshes after the event total, and one campaign's search entry
            // stuck behind for 15 refreshes
            const all = fundraiser({ region_public_id: ALL_CHARITIES_REGION_ID, total_amount_raised: 50000 });
            const cause1 = fundraiser({ region_public_id: "cause-1", total_amount_raised: 8000 });
            const cause2 = fundraiser({ region_public_id: "cause-2", total_amount_raised: 6000 });
            fundraisers.push(all, cause1, cause2);
            eventDirect = 400;
            eventTotal = 64400;

            const pending: { at: number, hit: TiltifyMultiSearchCampaign, amount: number }[] = [];
            let latest = await refresh(null);
            for (let i = 1; i <= 40; i++) {
                for (const [hit, amount] of [[all, 120], [cause1, 35 + (i % 4) * 10], [cause2, i % 3 === 0 ? 70 : 5]] as const) {
                    eventTotal += amount;
                    const delay = hit === cause2 && i >= 5 && i < 20 ? 20 - i : 1 + (i * 7 + amount) % 3;
                    pending.push({ at: i + delay, hit, amount });
                }
                for (const donation of pending.filter(donation => donation.at === i)) {
                    donate(donation.hit, donation.amount);
                }

                const next = await refresh(latest);
                expectNoCauseWentDown(latest, next);
                latest = next;
            }

            // Once the search has caught up, the causes add up to the event total again
            for (const donation of pending.filter(donation => donation.at > 40)) {
                donate(donation.hit, donation.amount);
            }
            latest = await refresh(latest);
            expect(causeSum(latest)).toBeGreaterThanOrEqual(latest.raised - 0.04);
            for (let i = 0; i < 9; i++) latest = await refresh(latest);
            expect(causeSum(latest)).toBeCloseTo(latest.raised, 1);
            expect(raisedByCause(latest)["cause-3"]).toBeCloseTo((all.amount_raised + 400) / 8, 2);
        });
    });
    describe("Jingle Jam 2025 replay", () => {
        // The finished 2025 event: every fundraiser from Tiltify's search (fundraisers-2025.json sums those with the same
        // region and type, keeping campaigns whose total includes supporting campaigns apart), the final event total,
        // Tiltify's own amount for the event and the manual adjustments in causes-2025.json
        const EVENT_TOTAL_2025 = 3501359.21;
        const EVENT_DIRECT_2025 = 41492;
        const ALL_CHARITIES_REGION_2025 = "0f5718f6-bf64-4001-b0ba-30195f81de02";

        function createEnv2025(): Env {
            const env = createEnv();
            env.ALL_CHARITIES_REGION_ID = ALL_CHARITIES_REGION_2025;
            env.JINGLE_JAM_DATA = { get: async (key: string) => key === "causes" ? JSON.stringify(causes2025) : "[]" } as unknown as KVNamespace;
            return env;
        }

        beforeEach(() => {
            for (const row of fundraisers2025) {
                fundraisers.push(fundraiser({
                    region_public_id: row.region_public_id,
                    type: row.type as TiltifyMultiSearchCampaign["type"],
                    status: "retired",
                    amount_raised: row.amount_raised,
                    total_amount_raised: row.total_amount_raised,
                }));
            }
            eventDirect = EVENT_DIRECT_2025;
            eventTotal = EVENT_TOTAL_2025;
        });

        it("gives each cause its fundraisers' own amounts plus an even share of the rest", async () => {
            const data = await getLatestData(createEnv2025());

            // Worked out separately from the tracker's code
            const causeIds = causes2025.map(cause => cause.id);
            const ownAmount = (rows: typeof fundraisers2025) => rows.reduce((sum, row) => sum + row.amount_raised, 0);
            const allCauses = ownAmount(fundraisers2025.filter(row => !causeIds.includes(row.region_public_id as string)));
            const searchLag = EVENT_TOTAL_2025 - ownAmount(fundraisers2025) - EVENT_DIRECT_2025;
            const overrides = causes2025.reduce((sum, cause) => sum + (cause.override || 0), 0);
            expect(searchLag).toBeCloseTo(440.69, 2);   // Search entries that never caught up with the event total

            for (const cause of causes2025) {
                const expected = ownAmount(fundraisers2025.filter(row => row.region_public_id === cause.id))
                    + (allCauses + EVENT_DIRECT_2025 + searchLag) / causeIds.length
                    + (cause.override || 0) - overrides / causeIds.length;
                const raised = data.causes.find(c => c.id === cause.id)!.raised;
                expect(Math.abs(raised - expected), cause.name).toBeLessThanOrEqual(0.01);
            }
            expect(Math.abs(data.causes.reduce((sum, cause) => sum + cause.raised, 0) - EVENT_TOTAL_2025)).toBeLessThanOrEqual(0.04);

            // Before, War Child counted £8,983.95 of supporting campaigns a second time (and every other cause lost its share of it)
            expect(Object.fromEntries(data.causes.map(cause => [cause.name, cause.raised]))).toEqual({
                "Autistica": 327015.49,
                "Become": 370165.12,
                "CALM": 504600.92,
                "The Grand Appeal": 468424.28,
                "Make-A-Wish": 468987.17,
                "The Trevor Project": 499392.28,
                "War Child": 469221.35,
                "WWF": 393552.61,
            });
        });
    });
});
