import { CONVERSATION_GROUPS, type ConversationGroupKey } from './consultationStatus'

// Which groups of the 「AIへの相談」 list the member folded, remembered per company
// in localStorage. A convenience only: anything unreadable means "as at first" (all open but FOLDED_AT_FIRST).

export const COLLAPSED_GROUPS_KEY_PREFIX = 'chatCollapsedGroups:'

/**
 * Folded until the member opens it (owner FB 2026-12-01 #54: hundreds of consultations the AI had alone filled the list):
 * the stored list then says `<key>:open`, so a value written before this group existed folds it too.
 */
export const FOLDED_AT_FIRST: readonly ConversationGroupKey[] = ['automatic']
const OPENED = ':open'

/** 「あなたの番」 never folds: the AI is waiting for the member there. */
export function canCollapse(key: ConversationGroupKey): boolean {
  return key !== 'needs-you'
}

/** The stored value, keeping only groups that exist and may fold; anything else → as at first. */
export function parseCollapsedGroups(raw: string | null): ReadonlySet<ConversationGroupKey> {
  let value: unknown = []
  try { value = raw ? JSON.parse(raw) : [] } catch { /* unreadable: as nothing stored */ }
  const list = Array.isArray(value) ? value : []
  const known = new Set<string>(CONVERSATION_GROUPS.map(group => group.key))
  const folded = new Set(list.filter((key): key is ConversationGroupKey => typeof key === 'string' && known.has(key) && canCollapse(key as ConversationGroupKey)))
  for (const key of FOLDED_AT_FIRST) if (!list.includes(`${key}${OPENED}`)) folded.add(key)
  return folded
}

/** What is stored for these folded groups (a group folded at first and now open is stored as opened). */
export function storedCollapsedGroups(folded: ReadonlySet<ConversationGroupKey>): string[] {
  return [...[...folded].filter(key => !FOLDED_AT_FIRST.includes(key)), ...FOLDED_AT_FIRST.filter(key => !folded.has(key)).map(key => `${key}${OPENED}`)]
}

/** Folded groups as shown: while searching every group is open, so a match is never hidden. */
export function shownCollapsedGroups(collapsed: ReadonlySet<ConversationGroupKey>, query: string): ReadonlySet<ConversationGroupKey> {
  return query.trim() ? new Set() : collapsed
}
