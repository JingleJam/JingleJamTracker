// Internal state (never in a response) that stops the money shared by every cause dipping between refreshes,
// because Tiltify's event total and its campaign search update at different times. Worked out by tiltify-cache/api.
export interface SharedHold {
    year: number;                   // The event the state belongs to: another year or event starts again
    fundraiserId: string;
    recentEventDirect: number[];    // Money given straight to the event (event total − campaign search) in the last few refreshes, newest last
    pool: number;                   // The money shared by every cause that the causes were given
    lowerRefreshes: number;         // Refreshes in a row the shared money has been lower than `pool`
}
