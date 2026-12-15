/**
 * A person's create must say where it goes (records.md "全社 is a choice"): nothing given is refused with
 * `PLACE_REQUIRED`. Fixtures that mean the whole company say `place: 'company'` through this, unless the body
 * already names a place or inherits one (a meeting link, or a task's まとまり: `place_follows`), or the actor is the AI.
 */
export function companyUnlessSaid<B>(body: B, actor?: { kind: string }): B {
  if (actor?.kind === 'ai' || body === null || typeof body !== 'object') return body
  const b = body as Record<string, unknown>
  if (b.folder != null || b.personal === true || b.members != null || b.place != null) return body
  const links = b.links as Record<string, unknown> | undefined
  if (links && (links.meeting != null || (links.bundle != null && b.type === 'task'))) return body
  return { ...b, place: 'company' } as B
}
