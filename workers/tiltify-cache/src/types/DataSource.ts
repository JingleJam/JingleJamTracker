import { ApiResponse } from "./ApiResponse";
import { FactDetails } from "./FactDetails";

// Where the TiltifyData Durable Object gets its data from: Tiltify, or generated demo data (DEMO_MODE)
export interface DataSource {
    readonly demo: boolean;     // Demo data is never persisted or restored, always refreshes, and skips the checks for failed Tiltify fetches
    getLatestData(previous?: ApiResponse | null): Promise<ApiResponse>;     // previous: the data from the last refresh, if any
    getFactDetails(id: string): Promise<FactDetails>;
}
