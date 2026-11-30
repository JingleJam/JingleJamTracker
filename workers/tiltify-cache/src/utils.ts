function sortByKey<T>(array: T[], key: keyof T): T[] {
  return array.sort((a, b) => {
      const x = a[key];
      const y = b[key];
      return (x < y) ? 1 : (x > y) ? -1 : 0;
  });
}

function roundAmount(val: number, decimals: number = 2): number {
  return +(Math.round(Number(val + "e+" + decimals)) + ("e-" + decimals));
}

function getRandomFloat(min: number, max: number): number {
  return Math.random() * (max - min) + min;
}

/**
 * Generates a URL-friendly slug from a string.
 * 
 * @param input - The string to convert to a slug
 * @returns A URL-friendly slug string
 */
function generateSlug(input: string | null): string | null {
  if (!input) return null;
  
  return input
    .toLowerCase()
    .trim()
    .replace(/&/g, ' and ')          // Replace & with " and " (with spaces)
    .replace(/\|/g, ' or ')          // Replace | with " or " (with spaces)
    .replace(/\s+/g, '-')            // Replace spaces with hyphens
    .replace(/_/g, '-')              // Replace underscores with hyphens
    .replace(/[^a-z0-9-]/g, '')      // Remove any non-alphanumeric characters except hyphens
    .replace(/-+/g, '-')             // Replace multiple consecutive hyphens with a single hyphen
    .replace(/^-+|-+$/g, '');        // Remove leading and trailing hyphens
}

/**
 * Gets the Durable Object storage key for a given event year.
 *
 * @param year - The Jingle Jam event year
 * @returns The cache key, e.g. "tiltify-data-2026"
 */
function getCacheKey(year: number): string {
  return `tiltify-data-${year}`;
}

/**
 * Gets the event's start and end for a given year: 1 December 17:00 to 15 December 08:00 UTC.
 *
 * @param year - The Jingle Jam event year
 * @returns The start and end, in ms since the epoch
 */
function getEventWindow(year: number): { start: number; end: number } {
  const y = Number(year);
  return {
    start: Date.UTC(y, 11, 1, 17, 0, 0),
    end: Date.UTC(y, 11, 15, 8, 0, 0),
  };
}

export {
  roundAmount,
  sortByKey,
  getRandomFloat,
  generateSlug,
  getCacheKey,
  getEventWindow
};

export { Router, jsonResponse, errorResponse } from './utils/router';
export type { HttpMethod, RouteHandler, RouteConfig, RouteParams } from './utils/router';