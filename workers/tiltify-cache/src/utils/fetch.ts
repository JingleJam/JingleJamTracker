/*
    Outbound requests with a time limit, and retries

    Tiltify's search sometimes hangs until a gateway in front of it gives up with a 504, about 60 seconds later.
    With no time limit of our own, that held up the whole refresh for those 60 seconds, after which it was thrown away.
*/

// Fetch, giving up after timeoutMs. The time limit also covers reading the response body.
export function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

// Run a request, trying it again if it fails (including timing out), up to attempts tries in all.
// The last failure is thrown.
export async function withRetries<T>(name: string, attempts: number, request: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await request();
        } catch (e) {
            if (attempt >= attempts) {
                throw e;
            }
            console.warn(`${name} failed (attempt ${attempt} of ${attempts}), retrying:`, e instanceof Error ? e.message : e);
        }
    }
}
