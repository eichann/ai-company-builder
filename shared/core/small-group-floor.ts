/**
 * The owner's rule for every count the admin reads (気づきの数, とまりの数): **a figure is shown only when at least
 * `SMALL_GROUP_FLOOR` different members count in it** — fewer (none included) and it is not shown, so nobody's own
 * presses can be read from a small team's figures (k = 5, the usual small-group threshold). One decision, one copy:
 * a reader of member-counted figures asks `fromEnoughMembers` rather than comparing against its own number
 * (`server/tests/unit/small-group-floor.test.ts`).
 *
 * Pure: imports nothing (server/tests/unit/core-purity.test.ts).
 */

/** The fewest different members a shown figure may come from. */
export const SMALL_GROUP_FLOOR = 5

/** Whether a figure that `members` different members count in may be shown. */
export function fromEnoughMembers(members: number): boolean {
  return members >= SMALL_GROUP_FLOOR
}
