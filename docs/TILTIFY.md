# 🧩 Tiltify Data Model

[← Back to README](../README.md) · [API](API.md) · [Web Pages](WEB-PAGES.md) · [Architecture](ARCHITECTURE.md) · [Local Development](LOCAL-DEVELOPMENT.md)

This page explains how Tiltify, the fundraising platform behind the Jingle Jam, stores and relates all the data in their system. It covers each object the tracker reads from Tiltify and how they link together.

> **You don't need to know any of this to use the API.** The Jingle Jam Tracker API exists to hide Tiltify's data model. It gives you the totals, causes and campaigns as simple JSON. This page is for contributors who work on the code that talks to Tiltify.

Tiltify stores the event as a few linked objects:

```mermaid
flowchart TD
    Cause["<b>Cause</b><br/>Jingle Jam"]
    Event["<b>Fundraising Event</b><br/>Jingle Jam 2026"]
    Region["<b>Region</b><br/>One per charity, e.g. Become"]
    Reward["<b>Reward</b><br/>Games Collection"]
    Campaign["<b>Campaign</b><br/>Run by a User or Team"]
    TeamEvent["<b>Team Event</b><br/>Run by a Team"]
    Supporting["<b>Supporting Campaign</b><br/>Run by a User"]

    Cause -->|has one per year| Event
    Event -->|has| Region
    Event -->|has| Reward
    Event -->|has many| Campaign
    Event -->|has many| TeamEvent
    Campaign -->|picks a charity| Region
    TeamEvent -->|picks a charity| Region
    Supporting -->|picks its own charity| Region
    Supporting -->|supports| TeamEvent
```

## The objects

### Cause

The cause refers to the Jingle Jam itself: the organisation that runs the fundraiser. It is the top level of everything and stays the same from one year to the next. Each year's event hangs off it, so the cause is what ties every year of the Jingle Jam together.

### Fundraising Event

A fundraising event represents a single Jingle Jam year, for example Jingle Jam 2026. A new one is created each year under the cause. It has a start and end date, and everything raised that year belongs to it: every campaign, team event, charity and reward for the year is attached to the event.

The event's total is the headline figure for the year. It includes the money raised by every campaign plus any donations made straight to the event. The tracker is set up to read one event at a time, and it is switched to the new event each year.

### Region

A region is one charity in one year's event, for example Become in Jingle Jam 2026. Tiltify calls them regions, but for the Jingle Jam, each region is a charity. When someone starts a campaign, they choose which charity it raises money for, and Tiltify saves that choice as the campaign's region.

Regions are created fresh for each year's event, so the same charity is a different region every year. The tracker keeps its own list of the year's charities and matches each campaign's region against it to work out how much each charity has raised.

A fundraiser has three choices:

- **One charity**: all its money goes to that charity.
- **All The Charities**: a special region that means "split my money evenly across every charity". Like the charity regions, it is a new region every year.
- **No charity**: the fundraiser has no region at all. The tracker treats this the same as All The Charities.

One thing to note is that Regions are relatively hidden from Tiltify's public API, so you won't find them doucumented in their API documentation.

### Reward

A reward is something donors get for donating. The Jingle Jam has one reward on the event: the Jingle Jam Games Collection, a collection of games donors receive when they give above a certain threshold. Tiltify tracks how many collections exist and how many are still left, and the tracker uses those two numbers to show how many have been claimed.

Each year has its own Games Collection with a different set of games, so each year's event gets a new reward. A reward belongs to one event only and is never reused in a later year. The games collection reward is required and automatically added to every campaign and team event.

## How are Donations handled?

Donations are made either to Campaigns or Team Events. Each has its own page, goal, charity and total. The difference is who owns them:

- **Campaign**: a fundraiser owned by one user, for example a streamer raising money on their own channel. A team can also own a campaign. Tiltify calls that a "team campaign", but it is still an ordinary campaign and isn't part of a team event.
- **Team Event**: a fundraiser run by a team, for example a group of creators raising money together. It has its own page, and people can donate directly to it, just like a campaign.

A **Supporting Campaign** is a campaign that sits under a team event. A user starts it to raise money for the team event instead of on its own. It still has its own page and total, but that money is also counted in the team event's total. A team event's total is therefore the money donated directly to the team event plus the money raised by all of its supporting campaigns.

A campaign owned by a team (not a team event) can have supporting campaigns too. In the search, a campaign supporting a team event has `team_event_public_id` set to the team event's id, and a campaign supporting a normal campaign has `campaign_fact_public_id` set to that campaign's id. Either way the parent's total includes its supporting campaigns. In 2025 eight campaigns had supporting campaigns, holding £8,983.95 between them, and in 2026 "POG.net and First Class Friends" has nine across five charities.

### Choosing a charity

Campaigns, team events and supporting campaigns each pick their own charity. A supporting campaign does **not** have to use its team event's (or parent campaign's) charity. It can pick a different single charity, All The Charities, or whatever the team event picked.

So the money in a team event, or in a campaign with supporting campaigns, can be going to several different charities at once: the parent's own charity for donations made directly to it, and each supporting campaign's charity for the money that campaign raised.

### A fundraiser's own amount and its total

Every fundraiser in the search has two amounts:

- `amount_raised`: its own donations only.
- `total_amount_raised`: its own donations plus its supporting campaigns'. For a fundraiser without supporting campaigns it's the same as `amount_raised`.

Tiltify's pages show `total_amount_raised`, and so do the tracker's campaign lists and campaign pages. The cause totals use `amount_raised`, so each pound is counted once.

GraphQL (`get_default_template_fact`) also has `amountRaised` and `totalAmountRaised` for each fundraiser, but for a campaign with supporting campaigns the two appear swapped compared with the search (seen live in 2026: Kip & Ivy's GraphQL `amountRaised` was the search's `total_amount_raised`, and the other way round). Team events match the search. Don't use per-fundraiser GraphQL amounts for the cause totals; use the search.

### How the tracker counts them

Each amount is counted once, towards the charity that was picked for it:

- **Every fundraiser** (campaign, supporting campaign, team event or auction house) counts only its own donations (`amount_raised`) towards the charity it picked. A team event's or a campaign's full total also includes its supporting campaigns, which are already counted on their own.
- **Donations made directly to the fundraising event** don't belong to any fundraiser. Tiltify records them as the event's own `amountRaised`, and the tracker splits them evenly across every charity. See [Donations to the Fundraising Event](#donations-to-the-fundraising-event).
- **Money the search hasn't caught up with yet** (the event total, minus every fundraiser's own donations, minus the event's own donations) is also split evenly across every charity, because which charity it belongs to isn't known yet.

## Donations to the Fundraising Event

Evet though I stated above that donations come in either through Campaigns or Team Events, they don't have to come in that way. Donations can also be added straight to the fundraising event.

The public can't donate to the event directly, because Tiltify has no donation page for it. These donations are added by the Jingle Jam's managers instead, usually as adjustments to the total or to record donations made outside of Tiltify.

A donation added to the event has no fundraiser and no charity attached. Tiltify records it in the event's own `amountRaised` (from `get_default_template_fact` on the event), while the event's `totalAmountRaised` is everything: the event's own donations plus every fundraiser's own donations. The tracker treats the event's `amountRaised` the same as All The Charities and splits it evenly across every charity. In 2025 it was £41,492.00; on the first evening of 2026 it was £0.

The event total minus every fundraiser's own donations minus the event's `amountRaised` should be £0, but Tiltify's search is behind the event total: usually by seconds, but some fundraisers' search entries stay behind for hours (in 2026 about 20 to 25 at a time, £1,600 to £1,900 in all). That money is also split evenly across every charity until the search catches up and it moves to its own charity. If the search is ahead of the event total for a moment, that money is already counted towards its charities, so nothing is taken back from the even split. The tracker smooths the split money between refreshes so a cause doesn't dip when the search catches up (see [How amounts are calculated](ARCHITECTURE.md#how-amounts-are-calculated)).

Before 2026's fix, the tracker worked this out as the event total minus every fundraiser's whole total. Supporting campaigns of normal campaigns were counted twice (once on their own and once in their parent's total, towards the parent's charity), and the event's own donations were only seen through what was left over.

### Assigning them to a charity

Sometimes a donation made to the event is meant for a specific charity, or for several charities in set amounts. Tiltify doesn't record this, so it has to be set by hand in [kv/causes.json](../kv/causes.json) using each cause's `override` field.

`override` is the amount, in pounds, of the event's direct donations that belongs to that charity. The tracker adds the override to that charity, then takes an equal share of it back from every charity, including that one. This moves the money out of the even split and into that charity, so the event total stays the same.

For example, with 8 charities, a manager adds £8,000 to the event for Become. By default, the tracker splits it evenly and gives each charity £1,000. Setting `"override": 8000` on Become adds £8,000 to Become and takes £1,000 back from each of the 8 charities. Become ends up with the full £8,000 and the other charities get nothing from that donation.

## User vs. Team

- **User**: a single Tiltify account belonging to one person. Users start campaigns and can join teams.
- **Team**: a group of users under one shared name. A team owns its team events and can also own campaigns. Its members can support its team events with supporting campaigns.
