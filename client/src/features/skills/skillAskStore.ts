// What the Skill screen shows of a private Skill's sharing (「管理する人に頼む」), per Skill folder, read through
// useSyncExternalStore: the first subscriber starts the read; asking reads it again.
import type { SkillAskState } from '../../../shared/skill-asks'

const UNREAD: SkillAskState = { success: false, error: 'この Skill を誰と使うかを確かめられませんでした。' }

const entries = new Map<string, SkillAskState>()
const listeners = new Map<string, Set<() => void>>()
const loading = new Set<string>()

export const skillAskKey = (rootPath: string, skillPath: string) => `${rootPath}\n${skillPath}`

export function skillAskEntry(key: string): SkillAskState | undefined {
  return entries.get(key)
}

export function putSkillAsk(key: string, state: SkillAskState): void {
  entries.set(key, state)
  for (const l of listeners.get(key) ?? []) l()
}

/** Read again (after asking, or when the Skill screen is opened anew). */
export function reloadSkillAsk(key: string, load: () => Promise<SkillAskState>): void {
  if (loading.has(key)) return
  loading.add(key)
  void load()
    .then(s => putSkillAsk(key, s && typeof s === 'object' ? s : UNREAD))
    .catch(() => putSkillAsk(key, UNREAD))
    .finally(() => loading.delete(key))
}

export function subscribeSkillAsk(key: string, load: () => Promise<SkillAskState>, listener: () => void): () => void {
  let set = listeners.get(key)
  if (!set) listeners.set(key, set = new Set())
  set.add(listener)
  if (set.size === 1) reloadSkillAsk(key, load)
  return () => {
    set!.delete(listener)
    if (set!.size === 0) listeners.delete(key)
  }
}
