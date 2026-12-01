import { generateSlug, getEventWindow, roundAmount, sortByKey } from "tiltify-cache/utils";
import { getFact, getCampaigns, getUserBySlug } from "tiltify-cache/dependencies/tiltify";
import { get as getYogscastAPI } from "tiltify-cache/dependencies/yogscast";
import { ApiResponse } from "tiltify-cache/types/ApiResponse";
import { Env } from "tiltify-cache/types/env";
import { Cause } from "tiltify-cache/types/Cause";
import { DonationHistory } from "tiltify-cache/types/DonationHistory";
import { YogscastDonationData } from "tiltify-cache/types/yogscast/YogscastDonationData";
import { Campaign } from "tiltify-cache/types/Campaign";
import { TiltifyMultiSearchCampaign, TiltifyMultiSearchResult } from "tiltify-cache/types/tiltify/TiltifyMultiSearchCampaign";
import { TiltifyTemplateFact } from "./types/tiltify/TiltifyTemplateFact";
import { TiltifyUser } from "./types/tiltify/TiltifyUser";
import { SharedHold } from "tiltify-cache/types/SharedHold";
import { OPTIONAL_LOOKUP_TIMEOUT_MS, TILTIFY_ATTEMPTS } from "tiltify-cache/constants";
import { withRetries } from "tiltify-cache/utils/fetch";

const maxSim = 6; // Maximum number of simultaneous fetches
const maxDescriptionLength = 1024;
const maxCampaigns = (20 * 900) - 2; // Maximum number of campaigns that can be fetched
const UNATTRIBUTED_REFRESHES = 4; // The money not in any fundraiser (direct donations to the event and the search lag) uses the lowest of this many refreshes (the search is usually 10-20 seconds behind)
const SHARED_LOWER_REFRESHES = 9; // The money shared by every cause only goes down once it has been lower for this many refreshes in a row (90 seconds). More than UNATTRIBUTED_REFRESHES, so a timing difference is never taken as a drop

// Old Team Data
// End of 2020 yogscast dollar amount = 2827226.00
// End of 2021 yogscast dollar amount = 6571211.42

// New User - @yogscast
// Pre-2022 Jingle Jam dollar amount = 36023.96
// End of 2022 yogscast dollar amount = 3368996.43
// Pre-2023 Jingle Jam dollar amount = 3371741.16
// End of 2023 yogscast dollar amount = 5747814.82
// Pre-2024 Jingle Jam dollar amount = 8215739.75
// End of 2025 yogscast dollar amount = 10544622.38
async function getSummaryData(env: Env, sharedHold: SharedHold | null = null): Promise<ApiResponse> {
  let campaignsComputed: Campaign[] = [];
  
  let causes: Cause[] = JSON.parse(await env.JINGLE_JAM_DATA.get('causes') || "") || [];

  let apiResponse = await getDefaultResponse(env, new Date(), causes);

  // Carry on smoothing the shared money from the previous refresh, unless it was for another year or event.
  // It's kept as it is if the campaigns don't load.
  if (sharedHold && sharedHold.year === env.YEAR && sharedHold.fundraiserId === env.FUNDRAISER_PUBLIC_ID) {
    apiResponse.sharedHold = sharedHold;
  }

  try {
    // Perform all Tiltify and Yogscast lookups in parallel. The Yogscast lookups only add the donation count and the
    // conversion rate, which have fallbacks, so if one fails the refresh carries on without it.
    // Each request has a time limit, and the event's totals are retried once, so one slow request can't hold up the refresh.
    const results = await Promise.all([
      withRetries('Tiltify event lookup', TILTIFY_ATTEMPTS, () => getFact(env.FUNDRAISER_PUBLIC_ID)),   // Gets Yearly Event Level Data
      getYogscastAPI().catch(e => optionalLookupFailed('Yogscast API', e)),         // Gets Yogscast API Data
      getUserBySlug(env.YOGSCAST_USERNAME, OPTIONAL_LOOKUP_TIMEOUT_MS).catch(e => optionalLookupFailed('Yogscast user', e))   // Gets Yogscast User Data
    ]);

    const eventData: TiltifyTemplateFact | null = results[0] as TiltifyTemplateFact | null;
    const yogscastAPI: YogscastDonationData | null = results[1] as YogscastDonationData | null;
    const yogscastUser: TiltifyUser | null = results[2] as TiltifyUser | null;

    /*
      Summary Data:
        - Yogscast Raised
        - Fundraisers Raised
        - Average Conversion Rate
        - Collections Redeemed
        - Collections Total
        - Donation Count
    */

    // Get the total amount raised from the whole event (Yogscast & Fundraisers)
    apiResponse.raised = parseFloat(eventData?.totalAmountRaised.value || "0");

    // Gets collections counts
    try {
      const rewards = (eventData?.rewards?.length || 0) > 0 ? eventData?.rewards : 0;
      if (rewards && rewards.length > 0) {
        apiResponse.collections.total = rewards[0].quantity;
        apiResponse.collections.redeemed = apiResponse.collections.total - rewards[0].remaining;
      }
    } catch {
      apiResponse.collections.total = env.COLLECTIONS_AVAILABLE;
      apiResponse.collections.redeemed = 0;
    }

    // Get donation counts from Yogscast API

    // If the average donation is less than 10, don't use the donations from the Yogscast API
    try {
      if(yogscastAPI?.donations && (apiResponse.raised/yogscastAPI?.donations) > 10) {
        //apiResponse.donations = (yogscastAPI?.donations - yogscastAPI?.donations_with_reward) + apiResponse.collections.redeemed || 0;
        apiResponse.donations = yogscastAPI?.donations || 0;
      } else {
        apiResponse.donations = apiResponse.collections.redeemed;
      }
    } catch {
      apiResponse.donations = apiResponse.collections.redeemed;
    }

    /*
      Campaigns:
        - Campaign List
        - Raised for each Cause
    */

    // Get the list of campaigns
    let campaigns: TiltifyMultiSearchCampaign[] = [];
    const causeIds = apiResponse.causes.map(cause => cause.id);

    // Get all campaigns from the fundraiser
    if (env.FUNDRAISER_PUBLIC_ID) {
      // The search returns at most 1000 results per filter, so fetch the campaigns in 3 groups:
      // the first half of the causes, the second half, and everything else (all charities, no region or an unknown region)
      const half = Math.ceil(causeIds.length / 2);
      const regionFilters = [causeIds.slice(0, half), causeIds.slice(half)]
        .filter(ids => ids.length > 0)
        .map(ids => `region_public_id IN [${ids.join(', ')}]`);
      regionFilters.push(causeIds.length > 0 ? `NOT region_public_id IN [${causeIds.join(', ')}]` : '');

      const groups = await Promise.all(regionFilters.map(filter => getCampaignGroup(env, filter)));
      campaigns = groups.flat();

      // Cycle through all campaigns and calculate the amount raised for each cause
      let campaignAmountPounds = 0;
      let sharedCampaignPounds = 0;     // Campaigns split across every cause
      for (const campaign of campaigns) {
        // Split the campaign across all causes if it has no region, the "All The Charities" region,
        // or a region that isn't one of this year's causes (e.g. a stale region from a copied campaign)
        const campaignRegionId = campaign.region_public_id || null;
        const isAllCauseCampaign = !campaignRegionId || campaignRegionId === env.ALL_CHARITIES_REGION_ID || !causeIds.includes(campaignRegionId);

        // Count only the fundraiser's own donations. The total of a team event, or of a campaign that has supporting
        // campaigns, includes its supporting campaigns, which are counted separately towards their own region.
        // For every other fundraiser amount_raised is the same as total_amount_raised.
        let raisedAmount = campaign.amount_raised || 0;
        campaignAmountPounds += raisedAmount;
        if (isAllCauseCampaign) {
          sharedCampaignPounds += raisedAmount;
        }

        // If the campaign donates to all charities, divide the amount by the number of causes.
        // Each cause's share is left unrounded here and only rounded once at the end: rounding every campaign's
        // share (e.g. £35 / 8 = £4.375 → £4.38) adds up to a few pence per campaign, mostly upwards.
        let causeAmount = roundAmount(raisedAmount);
        if (isAllCauseCampaign) {
          causeAmount = raisedAmount / apiResponse.causes.length;
        }

        // Add the amount to the correct cause
        for (const cause of apiResponse.causes) {
          // If the campaign is for a specific cause or applies to all causes
          if (cause.id === campaignRegionId || isAllCauseCampaign) {
            cause.raised += causeAmount;
            if (!isAllCauseCampaign) {
              cause.raisedDirect += causeAmount;
            }
          }
        }
      }

      // Share the money in the event total that isn't in any fundraiser between every cause:
      //   - donations made directly to the fundraising event (Tiltify's own amount for the event, without its fundraisers)
      //   - money the search hasn't caught up with yet (the search lag). The event total is always up to date, but some
      //     fundraisers' search entries are seconds, and sometimes hours, behind, so the cause it belongs to isn't known yet.
      // When the search is ahead of the event total the lag is negative. That money is already counted towards the causes
      // it was given to, so it isn't taken back from the shared money; the event total catches up within a refresh or two.
      // The event total and the campaign search update at different times, so the shared money is smoothed (see holdSharedMoney).
      const eventDirect = parseFloat(eventData?.amountRaised?.value || "0") || 0;
      const searchLag = apiResponse.raised - campaignAmountPounds - eventDirect;
      const unattributed = eventDirect + Math.max(searchLag, 0);
      const sharedHold = holdSharedMoney(sharedCampaignPounds, unattributed, apiResponse.sharedHold, env);
      apiResponse.sharedHold = sharedHold;

      const causeAmount = (sharedHold.pool - sharedCampaignPounds) / apiResponse.causes.length;
      for (const cause of apiResponse.causes) {
        cause.raised += causeAmount;
      }

      // Any manual adjustments to causes? This is if manual donations are made to the entire fundraiser, but not to a specific cause
      for(const cause of causes){
        if(cause.override){
          for(const apiCause of apiResponse.causes){
            if(cause.id === apiCause.id){
              apiCause.raised += cause.override;
              apiCause.raisedDirect += cause.override;   // Moves money from the shared amount to this cause
            }

            apiCause.raised -= cause.override/causes.length;
          }
        }
      }

      // Round the raised amounts for each cause
      for (const cause of apiResponse.causes) {
        cause.raised = roundAmount(cause.raised);
        cause.raisedDirect = roundAmount(cause.raisedDirect);
      }
    }

    // Get the Yogscast total amount raised to calculate the average conversion rate
    let yogscastRaisedDollars = Math.max(parseFloat(yogscastUser?.totalAmountRaised.value || "0") - env.DOLLAR_OFFSET, 0);
    let yogscastRaisedPounds = campaigns.find(campaign => campaign.username === env.YOGSCAST_USERNAME)?.total_amount_raised || 0;

    try {
      apiResponse.dollarConversionRate = parseFloat((yogscastRaisedDollars/yogscastRaisedPounds).toFixed(8)) || env.CONVERSION_RATE;
    } catch {
      apiResponse.dollarConversionRate = env.CONVERSION_RATE;
    }


    // Team events by id, so a supporting campaign can include its team event's details
    const teamEvents = new Map(campaigns.filter(campaign => campaign.type === 'team_event').map(campaign => [campaign.id, campaign]));

    // Create and format the campaign list from the Tiltify API data
    for (const campaign of campaigns) {
      const description = truncateDescription(campaign.description);

      // Skip campaigns without a username or if not published
      if (!campaign.username) {
        continue;
      }

      // Extract slug from URL or use clean_name converted to slug format
      const slug = campaign.url?.split('/').pop() || campaign.clean_name?.toLowerCase().replace(/\s+/g, '-') || '';

      // Get the user slug by replaccing the username with lowercase and dashes
      const userSlug = generateSlug(campaign.username) || '';
      const teamSlug = generateSlug(campaign.team_name) || '';

      // Get the cause id from the campaign's region
      const causeId = apiResponse.causes.find(cause => cause.id === campaign.region_public_id)?.id;

      // Increment the campaign (and live campaign) count for the cause
      if (causeId) {
        for (const cause of apiResponse.causes) {
          if (cause.id === causeId) {
            cause.campaigns++;
            if (campaign.live === true) {
              cause.live++;
            }
            break;
          }
        } 
      }

      campaignsComputed.push({
        id: campaign.id,
        slug: slug,
        name: campaign.name,
        description: description,
        url: campaign.url || `https://tiltify.com/@${campaign.username}/${slug}`,
        startTime: campaign.published_at_utc ? new Date(campaign.published_at_utc * 1000).toISOString(): null,
        raised: roundAmount(campaign.total_amount_raised || 0),
        goal: roundAmount(campaign.goal || 0),
        live: campaign.live === true,
        donationMatchMultiplier: (campaign.match_count || 0) + 1,   // match_count is the number of extra matches (1 = 2x)
        causeId: causeId || null,
        type: campaign.type === 'team_event' ? 'team_event' : 'campaign',
        team: campaign.team_public_id ? {
          name: campaign.team_name || '',
          slug: teamSlug,
          avatar: campaign.team_avatar?.src || '',
          url: `https://tiltify.com/+${teamSlug}`,
        } : null,
        teamEvent: getTeamEvent(teamEvents.get(campaign.team_event_public_id || '')),
        ...(campaign.type === 'team_event' ? getTeamEventBreakdown(campaign) : {}),
        user: {
          name: campaign.username,
          slug: userSlug,
          avatar: campaign.user_avatar?.src || campaign.fact_avatar?.src || '',
          url: `https://tiltify.com/@${userSlug}`,
        },
      });
    }

    // Sort the campaigns by the amount raised and limit the number of campaigns
    apiResponse.campaigns.count = campaignsComputed.length;
    apiResponse.campaigns.live = campaignsComputed.filter(campaign => campaign.live).length;
    apiResponse.campaigns.list = sortByKey(campaignsComputed, 'raised');

  } catch (e) {
    console.error(e);
  }

  return apiResponse;
}

// The money shared by every cause: campaigns split across every cause, plus the money in the event total that isn't in any
// fundraiser (donations made directly to the event, and the search lag). Tiltify's campaign search only updates every
// ~20 seconds but the event total updates every refresh, so the search lag swings by hundreds of pounds between refreshes:
// up while the search is behind (money given to one cause counted as shared for a moment), and down when it catches up.
// Shared out as it is, every cause would go down by its share of that swing.
//   - The amount used is the lowest of the last few refreshes, so money the search is about to give to a cause isn't shared out
//   - The shared money never goes down, unless it has been lower for several refreshes in a row (a refund or a correction)
function holdSharedMoney(sharedCampaigns: number, unattributed: number, previous: SharedHold | undefined, env: Env): SharedHold {
  const recentUnattributed = [...(previous?.recentUnattributed || []), unattributed].slice(-UNATTRIBUTED_REFRESHES);
  const pool = sharedCampaigns + Math.min(...recentUnattributed);
  const hold = { year: env.YEAR, fundraiserId: env.FUNDRAISER_PUBLIC_ID, recentUnattributed, pool, lowerRefreshes: 0 };

  if (!previous || pool >= previous.pool) {
    return hold;
  }

  const lowerRefreshes = previous.lowerRefreshes + 1;
  return lowerRefreshes >= SHARED_LOWER_REFRESHES ? hold : { ...hold, pool: previous.pool, lowerRefreshes };
}

// A lookup the refresh can do without failed, so carry on with its fallback
function optionalLookupFailed(name: string, error: unknown): null {
  console.warn(`${name} lookup failed, using its fallback:`, error instanceof Error ? error.message : error);
  return null;
}

// Shorten a long campaign description, marking where it was cut off
export function truncateDescription(description: string): string {
  return description?.length > maxDescriptionLength
    ? `${description.slice(0, maxDescriptionLength)}...`
    : description;
}

// A team event's total, split into donations made to the team event itself and to its supporting campaigns
function getTeamEventBreakdown(teamEvent: TiltifyMultiSearchCampaign): Pick<Campaign, 'raisedBreakdown'> {
  const raised = roundAmount(teamEvent.total_amount_raised || 0);
  const raisedTeamEvent = roundAmount(teamEvent.amount_raised || 0);

  return {
    raisedBreakdown: {
      teamEvent: raisedTeamEvent,
      campaigns: roundAmount(raised - raisedTeamEvent),
    },
  };
}

// The details of the team event a campaign supports, or null if it doesn't support one (or the team event isn't in this year's list)
function getTeamEvent(teamEvent: TiltifyMultiSearchCampaign | undefined): Campaign['teamEvent'] {
  if (!teamEvent) {
    return null;
  }

  return {
    id: teamEvent.id,
    name: teamEvent.name,
    slug: teamEvent.url?.split('/').pop() || generateSlug(teamEvent.name) || '',
    avatar: teamEvent.fact_avatar?.src || teamEvent.team_avatar?.src || '',
    url: teamEvent.url || '',
  };
}

// Get every campaign matching one group filter, fetching pages in parallel (chunks of 6 requests with 100 campaigns each).
// A page that fails or times out is retried, so one hung search request doesn't fail the whole refresh.
async function getCampaignGroup(env: Env, filter: string): Promise<TiltifyMultiSearchCampaign[]> {
  let campaigns: TiltifyMultiSearchCampaign[] = [];
  let offset = 0;
  let end = false;
  let totalHits = 0;

  while (offset <= maxCampaigns && !end) {
    const requests = Array.from({ length: maxSim }, (_, i) => {
      const page = offset + i;
      return withRetries(`Campaign search page ${page}`, TILTIFY_ATTEMPTS, () => getCampaigns(env.FUNDRAISER_PUBLIC_ID, filter, page));
    });
    const responses: TiltifyMultiSearchResult[] = await Promise.all(requests);
    offset += maxSim;

    for (const response of responses) {
      campaigns = campaigns.concat(response.hits);
      totalHits = Math.max(totalHits, response.totalHits);

      // Check if we've reached the last page
      if (response.page >= response.totalPages) {
        end = true;
        break;
      }
    }
  }

  // The search stops at 1000 results, so any campaigns past that in this group are missing
  if (totalHits >= 1000) {
    console.warn(`Campaign search hit the 1000 result limit for filter "${filter}", some campaigns may be missing`);
  }

  return campaigns;
}

// Get the default response data before any Tiltify or Yogscast API calls
export async function getDefaultResponse(env: Env, date = new Date(), causes: Cause[] | null = null): Promise<ApiResponse> {
  let donationHistory: DonationHistory[] = [];

  try {
    if(!causes){
      causes = JSON.parse(await env.JINGLE_JAM_DATA.get('causes') || "") || [];
    }
  } catch { }

  try {
    donationHistory = JSON.parse(await env.JINGLE_JAM_DATA.get('summary') || "") || [];
  } catch { }

  const causeObjects: Cause[] = causes?.map(cause => ({
    id: cause.id,
    slug: cause.slug || generateSlug(cause.name) || cause.id,
    name: cause.name,
    logo: cause.logo,
    borderedLogo: cause.borderedLogo || cause.logo,
    description: cause.description,
    color: cause.color,
    url: cause.url,
    donateUrl: cause.donateUrl,
    raised: 0,
    raisedDirect: 0,
    campaigns: 0,
    live: 0,
  })) || [];

  const eventWindow = getEventWindow(env.YEAR);

  return {
    date: date,
    event: {
      year: env.YEAR,
      start: new Date(eventWindow.start),
      end: new Date(eventWindow.end),
    },
    raised: 0,
    dollarConversionRate: env.CONVERSION_RATE,
    collections: {
      redeemed: 0,
      total: env.COLLECTIONS_AVAILABLE,
    },
    donations: 0,
    history: donationHistory || [],
    causes: causeObjects,
    campaigns: {
      count: 0,
      live: 0,
      list: [],
    },
  };
}


// Variables set in .dev.vars are strings, so turn the numeric ones into numbers
export function normalizeEnv(env: Env): void {
  env.DONATION_DIFFERENCE = parseInt(env.DONATION_DIFFERENCE.toString());
  env.DOLLAR_OFFSET = parseFloat(env.DOLLAR_OFFSET.toString());
  env.COLLECTIONS_AVAILABLE = parseInt(env.COLLECTIONS_AVAILABLE.toString());
  env.YEAR = parseInt(env.YEAR.toString());
  env.CONVERSION_RATE = parseFloat(env.CONVERSION_RATE.toString());
}

// Get the latest data from the Tiltify and Yogscast APIs, carrying on from the previous refresh's shared money (see holdSharedMoney)
export async function getLatestData(env: Env, sharedHold: SharedHold | null = null): Promise<ApiResponse> {
  normalizeEnv(env);

  return await getSummaryData(env, sharedHold);
}
