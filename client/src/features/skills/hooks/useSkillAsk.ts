import { useCallback, useSyncExternalStore } from 'react'
import { skillAskState, type SkillAskActions } from '../api'
import { reloadSkillAsk, skillAskEntry, skillAskKey, subscribeSkillAsk } from '../skillAskStore'

/** A private Skill's sharing as main last answered it (may the member share it here, their request), read when shown. */
export function useSkillAsk(rootPath: string, skillPath: string, actions?: SkillAskActions) {
  const key = skillAskKey(rootPath, skillPath)
  const load = useCallback(() => (actions ? skillAskState(rootPath, skillPath, actions) : skillAskState(rootPath, skillPath)), [rootPath, skillPath, actions])
  const subscribe = useCallback((listener: () => void) => subscribeSkillAsk(key, load, listener), [key, load])
  const state = useSyncExternalStore(subscribe, () => skillAskEntry(key), () => skillAskEntry(key))
  return { state, reload: () => reloadSkillAsk(key, load) }
}
