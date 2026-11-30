import { Env } from "tiltify-cache/types/env";
import { getCacheKey, jsonResponse, roundAmount, Router } from "tiltify-cache/utils";
import { CurrentGraphPoint } from "tiltify-cache/types/CurrentGraphPoint";
import { EventResponse } from "tiltify-cache/responses";
import { CHECK_ALARM_PATH, DURABLE_OBJECT_NAME, EVENT_API_PATH, GRAPH_STALE_MS, TIMELINE_API_PATH } from "tiltify-cache/constants";
import { getDemoMode } from "tiltify-cache/demo/clock";
import { DemoSource } from "tiltify-cache/demo/demoSource";
import { getGraphPlan, getGraphPoint, getRefreshMode, syncAlarm } from "tiltify-cache/schedule";

/*
  Graph Data Durable Object

  This Durable Object is responsible for caching the current graph data points for the Jingle Jam event.

  The first point is 0 at the event's start. After that the alarm fires on every GRAPH_REFRESH_TIME boundary from the start,
  up to and including the end, and records the total at that boundary's time, so points are evenly spaced even when an alarm
  runs late. A boundary that already has a point is skipped, and missed boundaries aren't filled in.
  The first timeline request and a cron every few minutes (CHECK_ALARM_PATH) check that the alarm is set as planned.

  When DEMO_MODE is set, it serves the demo's generated timeline instead, and its graph loop doesn't run.
*/
export class GraphData {
    storage: DurableObjectStorage;
    env: Env;
    private router: Router;
    private demo: DemoSource | null;
    private alarmChecked = false;

    constructor(state: DurableObjectState, env: Env) {
        this.storage = state.storage;
        this.env = env;
        const demoMode = getDemoMode(env);
        this.demo = demoMode ? new DemoSource(env, demoMode) : null;
        this.router = this.setupRouter();
    }

    private setupRouter(): Router {
        const router = new Router();

        // GET route: Get the current cached graph list
        router.get(TIMELINE_API_PATH, async (request, url) => {
            console.log('Called ' + url.pathname);

            if (this.demo) {
                return jsonResponse(await this.demo.getTimeline());
            }

            let data: any[] | null = await this.storage.get(getCacheKey(this.env.YEAR)) || [];

            // If the cached value is not found (first time load), create a default object and save it to the cache
            if (!data || data.length === 0) {
                data = await this.defaultObject();
                await this.storage.put(getCacheKey(this.env.YEAR), data);
            }

            await this.ensureAlarm();

            return jsonResponse(data);
        });

        // POST route: Manually update the current cached graph list
        router.post(
            TIMELINE_API_PATH,
            async (request, url) => {
                console.log('Called ' + url.pathname);

                // Set the graph list to the new data manually
                const data = await request.json();
                await this.storage.put(getCacheKey(this.env.YEAR), data);
                return jsonResponse({ success: true });
            },
            {
                requiresAuth: true,
                authToken: this.env.ADMIN_TOKEN,
            }
        );

        // POST route (internal, called by the cron): Check the graph alarm is set as planned, and fix it if not
        router.post(CHECK_ALARM_PATH, async () => {
            const check = this.demo ? 'ok' : await this.checkAlarm();
            const alarm = await this.storage.getAlarm();
            return jsonResponse({ check, alarm: alarm === null ? null : new Date(alarm).toISOString() });
        });

        return router;
    }

    // Handle HTTP requests from clients.
    async fetch(request: Request): Promise<Response> {
        return this.router.handle(request);
    }

    async alarm(): Promise<void> {
        // The demo's timeline is generated, so stop the loop rather than record demo points over the real ones
        if (this.demo) {
            return;
        }

        // An alarm left over from before REFRESH_MODE was turned off fires once, without recording a point
        if (getRefreshMode(this.env) === 'off') {
            return;
        }

        // Schedule the next boundary first so a failed point doesn't stop the loop
        const now = Date.now();
        const nextAlarm = getGraphPlan(this.env, now);
        if (nextAlarm !== null) {
            this.storage.setAlarm(nextAlarm);
        }

        console.log('Alarm Called, fetching latest graph data...');

        // Fetch the latest graph data
        const startTime = new Date();
        const graphData = await this.getLatestGraphData(now);
        const endTime = new Date();

        console.log(`Finished Fetching, caching result graph data... (${endTime.getTime() - startTime.getTime()}ms)`);

        // Cache the latest graph data if it is not null
        if (graphData !== null) {
            await this.storage.put(getCacheKey(this.env.YEAR), graphData);
        }
    }

    // Check the alarm is set as planned on the first timeline request (once per instance)
    private async ensureAlarm(): Promise<void> {
        if (this.alarmChecked) {
            return;
        }
        this.alarmChecked = true;

        try {
            await this.checkAlarm();
        } catch (e) {
            console.error('Failed to check the graph alarm', e);
        }
    }

    // Start, bring forward or delete the alarm so it matches the graph schedule
    private async checkAlarm(): Promise<string> {
        const check = await syncAlarm(this.storage, getGraphPlan(this.env));
        if (check !== 'ok') {
            console.log(`Graph alarm ${check}`);
        }
        return check;
    }

    // Get the graph data points with a new point for the current boundary, or null if there is nothing to record
    async getLatestGraphData(now: number = Date.now()): Promise<CurrentGraphPoint[] | null> {
        const boundary = getGraphPoint(this.env, now);
        if (boundary === null) {
            console.log('Skipped alarm, outside the event...');
            return null;
        }

        // Gets the current tiltify data from the real-time API endpoint
        const tiltifyData = await this.getLatestData();
        if (!tiltifyData) {
            console.log('Skipped alarm, no event data...');
            return null;
        }

        // A total that hasn't refreshed recently would draw a flat line, so leave a gap instead
        if (now - new Date(tiltifyData.meta.updatedAt).getTime() > GRAPH_STALE_MS) {
            console.log(`Skipped alarm, event data is stale (updated ${tiltifyData.meta.updatedAt})...`);
            return null;
        }

        // Get the previous graph data points
        let graphData: CurrentGraphPoint[] = [];
        try {
            graphData = (await this.storage.get(getCacheKey(this.env.YEAR))) || [];
        } catch (e) { }

        // If the graph data is empty, create a default object
        if (graphData.length === 0) {
            graphData = await this.defaultObject(tiltifyData);
        }

        // Skip a boundary that already has a point (a retried alarm, or the default point at the start)
        const last = graphData[graphData.length - 1];
        if (last && last.date >= boundary) {
            console.log('Skipped alarm, point already recorded...');
            return null;
        }

        const pounds = roundAmount(tiltifyData.raised);
        graphData.push(this.formatGraphData(new Date(boundary), pounds, roundAmount(pounds * tiltifyData.meta.dollarConversionRate)));

        return graphData;
    }

    // Get the default graph data point (either empty list or a 0 point)
    async defaultObject(data?: EventResponse): Promise<CurrentGraphPoint[]> {
        if (!data) {
            data = await this.getLatestData();
        }

        if (!data) {
            return [];
        }

        return [this.formatGraphData(new Date(data.meta.event.startsAt), 0, 0)];
    }

    // Create a graph data point from the tiltify data
    formatGraphData(date: Date, pounds: number, dollars: number): CurrentGraphPoint {
        return {
            "date": date.getTime(),
            "p": pounds,
            "d": dollars
        };
    }

    // Get the latest event data from the TiltifyData Durable Object the site uses
    async getLatestData(): Promise<EventResponse> {
        const id = this.env.TILTIFY_DATA.idFromName(DURABLE_OBJECT_NAME);
        const obj = this.env.TILTIFY_DATA.get(id);
        const resp = await obj.fetch("http://127.0.0.1" + EVENT_API_PATH);
        return await resp.json();
    }
}
