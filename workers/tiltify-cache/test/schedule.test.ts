import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getGraphPlan, getGraphPoint, getRefreshMode, getRefreshPlan, syncAlarm } from "tiltify-cache/schedule";
import { GraphData } from "tiltify-cache/do/graphData";
import worker from "tiltify-cache/index";
import { CHECK_ALARM_PATH, DURABLE_OBJECT_NAME } from "tiltify-cache/constants";
import { CurrentGraphPoint } from "tiltify-cache/types/CurrentGraphPoint";
import { Env } from "tiltify-cache/types/env";

/*
    Tests for the refresh schedule (REFRESH_MODE and the phases around the event), the alarm check,
    GraphData's points on each boundary, and the cron that checks both alarms.
*/

const YEAR = 2026;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.UTC(YEAR, 11, 1, 17);   // 1 Dec 17:00 UTC
const END = Date.UTC(YEAR, 11, 15, 8);     // 15 Dec 08:00 UTC
const END_OF_YEAR = Date.UTC(YEAR + 1, 0, 1);
const STEP = 10 * MINUTE;                  // GRAPH_REFRESH_TIME

function createEnv(overrides: Partial<Env> = {}): Env {
    return {
        YEAR,
        COLLECTIONS_AVAILABLE: 100000,
        DOLLAR_OFFSET: 0,
        DONATION_DIFFERENCE: 0,
        CONVERSION_RATE: 1.33,
        FUNDRAISER_PUBLIC_ID: "event",
        ALL_CHARITIES_REGION_ID: "all",
        YOGSCAST_USERNAME: "yogscast",
        LIVE_REFRESH_TIME: 10,
        GRAPH_REFRESH_TIME: 600,
        REFRESH_MODE: "auto",
        DEMO_MODE: "",
        ADMIN_TOKEN: undefined,
        JINGLE_JAM_DATA: {} as KVNamespace,
        TILTIFY_DATA: {} as DurableObjectNamespace,
        GRAPH_DATA: {} as DurableObjectNamespace,
        ...overrides,
    };
}

// Durable Object storage holding one alarm and a few values
function createStorage(alarm: number | null = null) {
    const values = new Map<string, unknown>();
    const storage = {
        alarm,
        values,
        get: async (key: string) => values.get(key),
        put: async (key: string, value: unknown) => { values.set(key, value); },
        getAlarm: async () => storage.alarm,
        setAlarm: async (time: number) => { storage.alarm = time; },
        deleteAlarm: async () => { storage.alarm = null; },
    };
    return storage;
}

describe("getRefreshMode", () => {
    it("is auto when empty, and not case-sensitive", () => {
        expect(getRefreshMode(createEnv({ REFRESH_MODE: "" }))).toBe("auto");
        expect(getRefreshMode(createEnv({ REFRESH_MODE: undefined }))).toBe("auto");
        expect(getRefreshMode(createEnv({ REFRESH_MODE: " Live " }))).toBe("live");
        expect(getRefreshMode(createEnv({ REFRESH_MODE: "OFF" }))).toBe("off");
    });

    it("falls back to auto with one warning for a value that isn't a mode", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

        expect(getRefreshMode(createEnv({ REFRESH_MODE: "on" }))).toBe("auto");
        expect(getRefreshMode(createEnv({ REFRESH_MODE: "on" }))).toBe("auto");
        expect(warn).toHaveBeenCalledTimes(1);

        warn.mockRestore();
    });
});

describe("getRefreshPlan", () => {
    const env = createEnv();

    it.each([
        ["before the week before the event", START - 7 * DAY - 1, null, START - 7 * DAY],
        ["the week before the event", START - 7 * DAY, 60, START - 7 * DAY + MINUTE],
        ["just before live refreshing starts", START - DAY - 30 * SECOND, 60, START - DAY],
        ["the day before the event", START - DAY, 10, START - DAY + 10 * SECOND],
        ["the event", START + 3 * DAY, 10, START + 3 * DAY + 10 * SECOND],
        ["just before live refreshing ends", END + DAY - 5 * SECOND, 10, END + DAY],
        ["the week after the event", END + DAY, 60, END + DAY + MINUTE],
        ["the rest of December", END + 8 * DAY, 3600, END + 8 * DAY + HOUR],
        ["the last refresh of the year", END_OF_YEAR - 30 * MINUTE, 3600, END_OF_YEAR],
        ["the new year", END_OF_YEAR, null, null],
        ["the next summer", Date.UTC(YEAR + 1, 5, 1), null, null],
    ])("in auto mode, %s", (_, now, interval, nextAlarm) => {
        expect(getRefreshPlan(env, now)).toEqual({ interval, nextAlarm });
    });

    it("refreshes live all year in live mode", () => {
        const live = createEnv({ REFRESH_MODE: "live" });
        const june = Date.UTC(YEAR, 5, 1);

        expect(getRefreshPlan(live, june)).toEqual({ interval: 10, nextAlarm: june + 10 * SECOND });
        expect(getRefreshPlan(live, END_OF_YEAR + DAY)).toEqual({ interval: 10, nextAlarm: END_OF_YEAR + DAY + 10 * SECOND });
    });

    it("never refreshes in off mode", () => {
        const off = createEnv({ REFRESH_MODE: "off" });

        expect(getRefreshPlan(off, START + DAY)).toEqual({ interval: null, nextAlarm: null });
        expect(getRefreshPlan(off, START - 30 * DAY)).toEqual({ interval: null, nextAlarm: null });
    });

    it("always refreshes live for demo data, even in off mode", () => {
        const demo = createEnv({ REFRESH_MODE: "off", DEMO_MODE: "running" });
        const june = Date.UTC(YEAR, 5, 1);

        expect(getRefreshPlan(demo, june)).toEqual({ interval: 10, nextAlarm: june + 10 * SECOND });
    });
});

describe("getGraphPlan", () => {
    const env = createEnv();

    it.each([
        ["weeks before the event", START - 30 * DAY, START + STEP],
        ["just before the event", START - 1, START + STEP],
        ["the start", START, START + STEP],
        ["a boundary", START + STEP, START + 2 * STEP],
        ["just after a boundary", START + STEP + 3 * SECOND, START + 2 * STEP],
        ["just before the end", END - SECOND, END],
        ["the end", END, null],
        ["after the event", END + DAY, null],
    ])("at %s", (_, now, nextAlarm) => {
        expect(getGraphPlan(env, now)).toBe(nextAlarm);
    });

    it("runs in live mode as in auto, and not at all in off mode or for demo data", () => {
        expect(getGraphPlan(createEnv({ REFRESH_MODE: "live" }), START + 5 * SECOND)).toBe(START + STEP);
        expect(getGraphPlan(createEnv({ REFRESH_MODE: "live" }), END + DAY)).toBeNull();
        expect(getGraphPlan(createEnv({ REFRESH_MODE: "off" }), START + 5 * SECOND)).toBeNull();
        expect(getGraphPlan(createEnv({ DEMO_MODE: "running" }), START + 5 * SECOND)).toBeNull();
    });
});

describe("getGraphPoint", () => {
    const env = createEnv();

    it.each([
        ["before the event", START - 1, null],
        ["the start", START, START],
        ["between boundaries", START + 2 * STEP + 5 * MINUTE, START + 2 * STEP],
        ["the end", END, END],
        ["a late alarm after the end", END + 5 * MINUTE, END],
        ["a step after the end", END + STEP, null],
    ])("at %s", (_, now, point) => {
        expect(getGraphPoint(env, now)).toBe(point);
    });

    // 2 hours doesn't divide the event's 327 hours, so the last boundary before the end is an hour before it
    it.each([
        ["the last boundary before the end", END - SECOND, END - HOUR],
        ["the end", END, END],
        ["a late alarm after the end", END + 90 * MINUTE, END],
        ["a step after the end", END + 2 * HOUR, null],
    ])("with an interval that doesn't divide the event, at %s", (_, now, point) => {
        const twoHours = createEnv({ GRAPH_REFRESH_TIME: 7200 });

        expect(getGraphPlan(twoHours, END - HOUR)).toBe(END);
        expect(getGraphPoint(twoHours, now)).toBe(point);
    });
});

describe("syncAlarm", () => {
    const NOW = START;

    it("starts a missing alarm", async () => {
        const storage = createStorage(null);
        expect(await syncAlarm(storage as unknown as DurableObjectStorage, NOW + MINUTE, NOW)).toBe("started");
        expect(storage.alarm).toBe(NOW + MINUTE);
    });

    it("brings forward an alarm later than planned", async () => {
        const storage = createStorage(NOW + HOUR);
        expect(await syncAlarm(storage as unknown as DurableObjectStorage, NOW + MINUTE, NOW)).toBe("moved");
        expect(storage.alarm).toBe(NOW + MINUTE);
    });

    it("leaves an alarm at or before the planned time alone", async () => {
        for (const alarm of [NOW + MINUTE, NOW + 5 * SECOND, NOW - SECOND]) {
            const storage = createStorage(alarm);
            expect(await syncAlarm(storage as unknown as DurableObjectStorage, NOW + MINUTE, NOW)).toBe("ok");
            expect(storage.alarm).toBe(alarm);
        }
    });

    it("deletes an alarm when there should be none", async () => {
        const storage = createStorage(NOW + MINUTE);
        expect(await syncAlarm(storage as unknown as DurableObjectStorage, null, NOW)).toBe("deleted");
        expect(storage.alarm).toBeNull();

        expect(await syncAlarm(storage as unknown as DurableObjectStorage, null, NOW)).toBe("ok");
    });

    it("never deletes an alarm that is already due, as it is about to fire or being retried", async () => {
        for (const alarm of [NOW, NOW - SECOND, NOW - HOUR]) {
            const storage = createStorage(alarm);
            expect(await syncAlarm(storage as unknown as DurableObjectStorage, null, NOW)).toBe("ok");
            expect(storage.alarm).toBe(alarm);
        }
    });
});

describe("GraphData", () => {
    const KEY = `tiltify-data-${YEAR}`;
    let raised: number;
    let updatedAt: number;
    let instanceNames: string[];

    // A TiltifyData namespace serving an event response with the current total
    function tiltifyData(): DurableObjectNamespace {
        return {
            idFromName: (name: string) => { instanceNames.push(name); return name; },
            get: () => ({
                fetch: async () => Response.json({
                    meta: {
                        updatedAt: new Date(updatedAt).toISOString(),
                        event: { year: YEAR, startsAt: new Date(START).toISOString(), endsAt: new Date(END).toISOString() },
                        dollarConversionRate: 1.5,
                    },
                    raised,
                }),
            }),
        } as unknown as DurableObjectNamespace;
    }

    function createGraphData(env: Env = createEnv()) {
        const storage = createStorage();
        const graphData = new GraphData({ storage } as unknown as DurableObjectState, { ...env, TILTIFY_DATA: tiltifyData() });
        return { graphData, storage };
    }

    // Fire the alarm at a time, with event data updated just before it
    async function fireAt(graphData: GraphData, time: number) {
        vi.setSystemTime(time);
        updatedAt = time - 5 * SECOND;
        await graphData.alarm();
    }

    beforeEach(() => {
        raised = 0;
        instanceNames = [];
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.spyOn(console, "log").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("records a point at each boundary's time, starting from 0 at the event's start", async () => {
        const { graphData, storage } = createGraphData();

        raised = 100;
        await fireAt(graphData, START + STEP + 2 * SECOND);
        raised = 250;
        await fireAt(graphData, START + 2 * STEP + 40 * SECOND);

        expect(storage.values.get(KEY)).toEqual([
            { date: START, p: 0, d: 0 },
            { date: START + STEP, p: 100, d: 150 },
            { date: START + 2 * STEP, p: 250, d: 375 },
        ]);
        expect(storage.alarm).toBe(START + 3 * STEP);
        expect(instanceNames).toContain(DURABLE_OBJECT_NAME);
    });

    it("skips a boundary that already has a point", async () => {
        const { graphData, storage } = createGraphData();

        raised = 100;
        await fireAt(graphData, START + STEP);
        raised = 200;
        await fireAt(graphData, START + STEP + 30 * SECOND);

        expect(storage.values.get(KEY)).toEqual([
            { date: START, p: 0, d: 0 },
            { date: START + STEP, p: 100, d: 150 },
        ]);
    });

    it("records the final total at the end, then stops", async () => {
        const { graphData, storage } = createGraphData();
        storage.values.set(KEY, [{ date: START, p: 0, d: 0 }]);

        raised = 1000;
        await fireAt(graphData, END + 3 * SECOND);

        expect(storage.values.get(KEY)).toEqual([
            { date: START, p: 0, d: 0 },
            { date: END, p: 1000, d: 1500 },
        ]);
        expect(storage.alarm).toBeNull();
    });

    it("keeps the final alarm when the cron checks it just before it fires", async () => {
        const { graphData, storage } = createGraphData();
        storage.values.set(KEY, [{ date: START, p: 0, d: 0 }]);
        storage.alarm = END;

        vi.setSystemTime(END + 500);
        const response = await graphData.fetch(new Request("http://127.0.0.1" + CHECK_ALARM_PATH, { method: "POST" }));
        expect(await response.json()).toEqual({ check: "ok", alarm: new Date(END).toISOString() });
        expect(storage.alarm).toBe(END);

        storage.alarm = null;   // The runtime clears an alarm as it fires
        raised = 1000;
        await fireAt(graphData, END + 2 * SECOND);

        expect(storage.values.get(KEY)).toEqual([
            { date: START, p: 0, d: 0 },
            { date: END, p: 1000, d: 1500 },
        ]);
        expect(storage.alarm).toBeNull();
    });

    it("records the final total at the end when the interval doesn't divide the event", async () => {
        const { graphData, storage } = createGraphData(createEnv({ GRAPH_REFRESH_TIME: 7200 }));
        storage.values.set(KEY, [{ date: START, p: 0, d: 0 }, { date: END - HOUR, p: 900, d: 1350 }]);

        raised = 1000;
        await fireAt(graphData, END + 3 * SECOND);

        expect(storage.values.get(KEY)).toEqual([
            { date: START, p: 0, d: 0 },
            { date: END - HOUR, p: 900, d: 1350 },
            { date: END, p: 1000, d: 1500 },
        ]);
    });

    it("records nothing when an alarm fires after REFRESH_MODE was turned off", async () => {
        const { graphData, storage } = createGraphData(createEnv({ REFRESH_MODE: "off" }));
        storage.values.set(KEY, [{ date: START, p: 0, d: 0 }]);

        raised = 100;
        await fireAt(graphData, START + STEP);

        expect(storage.values.get(KEY)).toEqual([{ date: START, p: 0, d: 0 }]);
        expect(storage.alarm).toBeNull();
    });

    it("leaves a gap rather than recording stale event data", async () => {
        const { graphData, storage } = createGraphData();
        storage.values.set(KEY, [{ date: START, p: 0, d: 0 }]);

        vi.setSystemTime(START + 3 * STEP);
        updatedAt = START + 3 * STEP - 11 * MINUTE;
        await graphData.alarm();

        expect(storage.values.get(KEY)).toEqual([{ date: START, p: 0, d: 0 }]);
        expect(storage.alarm).toBe(START + 4 * STEP);
    });

    it("records nothing outside the event", async () => {
        const { graphData, storage } = createGraphData();

        await fireAt(graphData, START - HOUR);

        expect(storage.values.has(KEY)).toBe(false);
        expect(storage.alarm).toBe(START + STEP);
    });

    it("starts its alarm from the cron's check", async () => {
        const { graphData, storage } = createGraphData();
        vi.setSystemTime(START - DAY);

        const response = await graphData.fetch(new Request("http://127.0.0.1" + CHECK_ALARM_PATH, { method: "POST" }));

        expect(await response.json()).toEqual({ check: "started", alarm: new Date(START + STEP).toISOString() });
        expect(storage.alarm).toBe(START + STEP);
    });
});

describe("cron", () => {
    it("checks the alarm of both Durable Objects the site uses", async () => {
        const calls: string[] = [];
        const namespace = (name: string) => ({
            idFromName: (id: string) => id,
            get: (id: string) => ({
                fetch: async (url: string, init?: RequestInit) => {
                    calls.push(`${name} ${id} ${init?.method} ${new URL(url).pathname}`);
                    return Response.json({ check: "ok", alarm: null });
                },
            }),
        }) as unknown as DurableObjectNamespace;
        vi.spyOn(console, "log").mockImplementation(() => {});

        const env = createEnv({ TILTIFY_DATA: namespace("TiltifyData"), GRAPH_DATA: namespace("GraphData") });
        await worker.scheduled({} as ScheduledController, env, {} as ExecutionContext);

        expect(calls.sort()).toEqual([
            `GraphData ${DURABLE_OBJECT_NAME} POST ${CHECK_ALARM_PATH}`,
            `TiltifyData ${DURABLE_OBJECT_NAME} POST ${CHECK_ALARM_PATH}`,
        ]);
        vi.restoreAllMocks();
    });

    it("fails when a check fails, after checking the other", async () => {
        let checked = 0;
        const namespace = (ok: boolean) => ({
            idFromName: (id: string) => id,
            get: () => ({ fetch: async () => { checked++; return ok ? Response.json({ check: "ok" }) : new Response("down", { status: 500 }); } }),
        }) as unknown as DurableObjectNamespace;
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});

        const env = createEnv({ TILTIFY_DATA: namespace(false), GRAPH_DATA: namespace(true) });
        await expect(worker.scheduled({} as ScheduledController, env, {} as ExecutionContext)).rejects.toThrow("Alarm check failed");
        expect(checked).toBe(2);
        vi.restoreAllMocks();
    });
});
