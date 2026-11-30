import { CHECK_ALARM_PATH, DURABLE_OBJECT_NAME } from "tiltify-cache/constants";
import { Env } from "tiltify-cache/types/env";

export { GraphData } from "tiltify-cache/do/graphData";
export { TiltifyData } from "tiltify-cache/do/tiltifyData";

/*
  The cron (see [triggers] in wrangler.toml) checks that both Durable Objects' alarms are set as their schedule plans,
  so a loop that stopped is started again within a few minutes, without waiting for a request.
*/
export default {
    async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
        const results = await Promise.allSettled([
            checkAlarm('TiltifyData', env.TILTIFY_DATA),
            checkAlarm('GraphData', env.GRAPH_DATA),
        ]);

        const failed = results.filter(result => result.status === 'rejected');
        if (failed.length > 0) {
            throw new Error(`Alarm check failed for ${failed.length} Durable Object(s)`);
        }
    },
};

async function checkAlarm(name: string, namespace: DurableObjectNamespace): Promise<void> {
    try {
        const obj = namespace.get(namespace.idFromName(DURABLE_OBJECT_NAME));
        const response = await obj.fetch('http://127.0.0.1' + CHECK_ALARM_PATH, { method: 'POST' });
        const body = await response.text();
        if (!response.ok) {
            throw new Error(`${response.status} ${body}`);
        }
        console.log(`${name} alarm check: ${body}`);
    } catch (e) {
        console.error(`${name} alarm check failed`, e);
        throw e;
    }
}
