import { YogscastDonationData } from "tiltify-cache/types/yogscast/YogscastDonationData";
import { OPTIONAL_LOOKUP_TIMEOUT_MS } from "tiltify-cache/constants";
import { fetchWithTimeout } from "tiltify-cache/utils/fetch";

/*
    Gets the data from the Yogscast API endpoint

    Used for:
        - Getting the donation count
*/
export async function get(): Promise<YogscastDonationData> {
    const response = await fetchWithTimeout('https://jinglejam.yogscast.com/api/total', {}, OPTIONAL_LOOKUP_TIMEOUT_MS);
    // Outside the event it can be down, answering with an HTML error page
    if (!response.ok) {
        throw new Error(`Yogscast API returned ${response.status}`);
    }
    return await response.json();
}
