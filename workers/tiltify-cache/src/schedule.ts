import { Env } from "tiltify-cache/types/env";
import { getDemoMode } from "tiltify-cache/demo/clock";
import { getEventWindow } from "tiltify-cache/utils";
import {
    NEAR_EVENT_LEAD_MS,
    LIVE_LEAD_MS,
    LIVE_TAIL_MS,
    NEAR_EVENT_TAIL_MS,
    NEAR_EVENT_REFRESH_TIME,
    WIND_DOWN_REFRESH_TIME
} from "tiltify-cache/constants";

/*
  Refresh Schedule

  When the Durable Objects' alarms run, worked out from YEAR and the time, so nothing needs switching on for the event.
  REFRESH_MODE picks how:
    - auto (the default): TiltifyData follows the phases below, and GraphData records a point every GRAPH_REFRESH_TIME during the event
    - live: TiltifyData refreshes every LIVE_REFRESH_TIME all year (local development), and GraphData runs as in auto
    - off: neither runs on a timer. An admin refresh still works, and a cold start still fetches once.
  Demo data (DEMO_MODE) always refreshes every LIVE_REFRESH_TIME, and the graph doesn't run.

  TiltifyData's phases, from the event's start (S) and end (E):
    S - 7 days  → S - 1 day     every NEAR_EVENT_REFRESH_TIME (1 minute)
    S - 1 day   → E + 1 day     every LIVE_REFRESH_TIME (10 seconds)
    E + 1 day   → E + 8 days    every NEAR_EVENT_REFRESH_TIME (1 minute)
    E + 8 days  → 1 January     every WIND_DOWN_REFRESH_TIME (1 hour)
  Outside them there is no timed refresh. Before the first phase, the alarm is set for its start.

  Each next alarm is the sooner of the next refresh and the next phase change, so a phase starts on time.
*/

export const REFRESH_MODES = ['auto', 'live', 'off'] as const;
export type RefreshMode = typeof REFRESH_MODES[number];

export interface RefreshPhase {
    from: number;       // ms since the epoch, inclusive
    to: number;         // ms since the epoch, exclusive
    interval: number;   // seconds between refreshes
}

export interface RefreshPlan {
    interval: number | null;    // Seconds between refreshes now, or null when there is no timed refresh
    nextAlarm: number | null;   // When the alarm should next fire (ms since the epoch), or null for no alarm
}

const warnedModes = new Set<string>();

// The refresh mode set in REFRESH_MODE (not case-sensitive). Empty is auto, and a value that isn't a mode is auto with a warning.
export function getRefreshMode(env: Env): RefreshMode {
    const mode = (env.REFRESH_MODE || '').trim().toLowerCase();
    if (!mode) {
        return 'auto';
    }
    if (REFRESH_MODES.includes(mode as RefreshMode)) {
        return mode as RefreshMode;
    }

    if (!warnedModes.has(mode)) {
        warnedModes.add(mode);
        console.warn(`Invalid REFRESH_MODE "${env.REFRESH_MODE}". Use ${REFRESH_MODES.join(', ')}. Using auto.`);
    }
    return 'auto';
}

// TiltifyData's refresh phases for the event year, in order
export function getRefreshPhases(env: Env): RefreshPhase[] {
    const { start, end } = getEventWindow(env.YEAR);
    const endOfYear = Date.UTC(Number(env.YEAR) + 1, 0, 1);
    const live = Number(env.LIVE_REFRESH_TIME);

    return [
        { from: start - NEAR_EVENT_LEAD_MS, to: start - LIVE_LEAD_MS, interval: NEAR_EVENT_REFRESH_TIME },
        { from: start - LIVE_LEAD_MS, to: end + LIVE_TAIL_MS, interval: live },
        { from: end + LIVE_TAIL_MS, to: end + LIVE_TAIL_MS + NEAR_EVENT_TAIL_MS, interval: NEAR_EVENT_REFRESH_TIME },
        { from: end + LIVE_TAIL_MS + NEAR_EVENT_TAIL_MS, to: endOfYear, interval: WIND_DOWN_REFRESH_TIME },
    ];
}

// How often TiltifyData refreshes at this time, and when its alarm should next fire
export function getRefreshPlan(env: Env, now: number = Date.now()): RefreshPlan {
    const mode = getDemoMode(env) ? 'live' : getRefreshMode(env);

    if (mode === 'off') {
        return { interval: null, nextAlarm: null };
    }

    if (mode === 'live') {
        const interval = Number(env.LIVE_REFRESH_TIME);
        return { interval, nextAlarm: now + interval * 1000 };
    }

    const phases = getRefreshPhases(env);
    const phase = phases.find(p => now >= p.from && now < p.to);
    if (phase) {
        return { interval: phase.interval, nextAlarm: Math.min(now + phase.interval * 1000, phase.to) };
    }

    // Before the first phase, wake up when it starts. After the last, stop.
    return { interval: null, nextAlarm: now < phases[0].from ? phases[0].from : null };
}

// When GraphData's alarm should next fire: the next GRAPH_REFRESH_TIME boundary from the event's start, up to and including its end.
// Null when the event is over, the refresh mode is off, or demo data is served.
export function getGraphPlan(env: Env, now: number = Date.now()): number | null {
    if (getDemoMode(env) || getRefreshMode(env) === 'off') {
        return null;
    }

    const { start, end } = getEventWindow(env.YEAR);
    if (now >= end) {
        return null;
    }

    // The first point at the start is the default 0, so the first alarm is one step in
    const step = Number(env.GRAPH_REFRESH_TIME) * 1000;
    const next = Math.max(1, Math.floor((now - start) / step) + 1);
    return Math.min(start + next * step, end);
}

// The graph boundary a point recorded now belongs to: the latest one at or before now, capped at the event's end.
// Null before the event, or more than one step after its end.
export function getGraphPoint(env: Env, now: number = Date.now()): number | null {
    const { start, end } = getEventWindow(env.YEAR);
    const step = Number(env.GRAPH_REFRESH_TIME) * 1000;
    if (now < start || now >= end + step) {
        return null;
    }

    // The final alarm is at the end, which is only on a boundary when the step divides the event's length
    if (now >= end) {
        return end;
    }

    return start + Math.floor((now - start) / step) * step;
}

export type AlarmCheck = 'ok' | 'started' | 'moved' | 'deleted';

// Make the stored alarm match the plan: start it if it is missing, bring it forward if it is later than planned,
// and delete it if there should be none. An alarm at or before the planned time is left alone.
// An alarm that is already due is never deleted: it is about to fire or is being retried, and may be the last one
// (e.g. the graph's point at the event's end). Its handler doesn't schedule another when there should be none.
export async function syncAlarm(storage: DurableObjectStorage, expected: number | null, now: number = Date.now()): Promise<AlarmCheck> {
    const current = await storage.getAlarm();

    if (expected === null) {
        if (current === null || current <= now) {
            return 'ok';
        }
        await storage.deleteAlarm();
        return 'deleted';
    }

    if (current === null) {
        await storage.setAlarm(expected);
        return 'started';
    }
    if (current > expected) {
        await storage.setAlarm(expected);
        return 'moved';
    }
    return 'ok';
}
