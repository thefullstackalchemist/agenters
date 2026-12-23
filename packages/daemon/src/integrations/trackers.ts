/**
 * Issue trackers Agenters can read tickets from. Each integration (Linear first) registers here; Puppetmaster
 * only asks "these ids from that source", so it never depends on a tracker.
 */
import type { Ticket } from "@agenters/shared";
import { HttpError } from "../http.js";
import type { KeyVault } from "../keys.js";
import { linearClient, linearErrors } from "./linear.js";

export interface Tracker {
  /** These tickets, fresh from the tracker, in the order given. */
  tickets(ids: string[]): Promise<Ticket[]>;
  /** Comment on tickets and move them to review (only when a run allows it). */
  update?(tickets: Ticket[], comment: string): Promise<void>;
}

export function trackers(keys: KeyVault): Record<string, Tracker> {
  return {
    linear: {
      tickets: (ids) => linearErrors(() => linearClient(keys).issuesByIds(ids)),
      update: (tickets, comment) =>
        linearErrors(async () => {
          const c = linearClient(keys);
          for (const t of tickets) {
            await c.comment(t.id, comment);
            await c.moveToReview(t.id);
          }
        }),
    },
  };
}

export function trackerFor(keys: KeyVault, source: string): Tracker {
  const t = trackers(keys)[source];
  if (!t) throw new HttpError(400, `Unknown ticket source "${source}".`);
  return t;
}
