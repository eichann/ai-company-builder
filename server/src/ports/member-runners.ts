/**
 * Whose cloud runner is whose (the runner's number of each member), and the runners whose records are to be removed because
 * their member left (db/schema/member-runners.ts). A number is marked by the database itself when its membership ends.
 */
export interface MemberRunnerRepository {
  /** The member's runner number, or null: they never connected one since they joined. */
  numberOf(companyId: string, userId: string): string | null
  /** The member's runner number, made now if they have none (`fresh` is used then). Only for a member. */
  numberFor(companyId: string, userId: string, fresh: string, at: string): string
  /** The number's member left: nothing it sends or is sent counts any more (true also after the removal is confirmed). */
  removed(runnerId: string): boolean
  /** Numbers whose removal is not confirmed, the one asked longest ago (or never) first. */
  toRemove(limit: number): string[]
  asked(runnerId: string, at: string): void
  confirmed(runnerId: string, at: string): void
  /** How many are not confirmed, since when the oldest waits, and when the operator was last told. */
  waiting(): { count: number; oldestMarkedAt: string | null; lastWarnedAt: string | null }
  /** The operator was told of what waits now. */
  warned(at: string): void
}

/** The runner's side of it. */
export interface RunnerRecordRemover {
  /** Ask a runner to forget its member's record. true: it says it did (asked twice, the same); false: no answer, or not done. */
  remove(runnerId: string): Promise<boolean>
}
