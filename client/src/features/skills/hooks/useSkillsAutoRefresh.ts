import { useCallback, useEffect, useRef } from 'react'
import { isChatInputRecentlyActive } from '../../../shared/lib/chatInputActivity'
import { subscribeFileChanges } from '../../../shared/lib/fileEvents'
import { perfMark } from '../../../shared/lib/perfDiagnostics'
import { scanAffected, skillsScopesAffected } from '../../../../shared/skills-refresh'
import { subscribeSkillShelfChanges } from '../api'

const SKILLS_MAX_DEFER_COUNT = 4

interface Options {
  rootPath: string | undefined
  /** The folders whose Skills are listed ('' = company-wide). */
  folders: readonly string[]
  refreshSkills: () => unknown
}

/**
 * Rescans the skills when a file event touches what the scans read (the AI
 * or a sync added, changed or removed a skill), without the member doing
 * anything: the listed places' Skills (the Skill tab, the slash commands and ⌘K read one list).
 */
export function useSkillsAutoRefresh({ rootPath, folders, refreshSkills }: Options) {
  // Skills rescans requested by file events, coalesced (120 ms, deferred up to
  // 1 s while the member is typing in the chat).
  const pendingSkillsRefreshRef = useRef(false)
  const deferredSkillsRefreshTimerRef = useRef<number | null>(null)
  const skillsDeferCountRef = useRef(0)

  const requestDeferredSkillsRefresh = useCallback(() => {
    pendingSkillsRefreshRef.current = true
    if (deferredSkillsRefreshTimerRef.current != null) return
    skillsDeferCountRef.current = 0

    const run = () => {
      if (!pendingSkillsRefreshRef.current) {
        deferredSkillsRefreshTimerRef.current = null
        return
      }

      if (isChatInputRecentlyActive() && skillsDeferCountRef.current < SKILLS_MAX_DEFER_COUNT) {
        skillsDeferCountRef.current++
        perfMark('skill_layout.refresh_skills.deferred_for_chat_input')
        deferredSkillsRefreshTimerRef.current = window.setTimeout(run, 250)
        return
      }

      pendingSkillsRefreshRef.current = false
      deferredSkillsRefreshTimerRef.current = null
      skillsDeferCountRef.current = 0
      void refreshSkills()
    }

    deferredSkillsRefreshTimerRef.current = window.setTimeout(run, 120)
  }, [refreshSkills])

  useEffect(() => {
    return () => {
      if (deferredSkillsRefreshTimerRef.current != null) {
        window.clearTimeout(deferredSkillsRefreshTimerRef.current)
      }
    }
  }, [])

  // Rescan skills when a file event touches what the scans read: any
  // .claude/skills/ inside the shown department (any depth), the root
  // .claude/skills/ (company-wide view and slash commands), the root
  // .gitignore (private marks), or folders moved in/out of the department
  // (shared/skills-refresh.ts). The main process drops its cache on the same
  // events; the renderer's refresh is forced anyway.
  // What the company delivered changed without any file changing (a name clash, a Skill taken over).
  useEffect(() => {
    if (!rootPath) return
    return subscribeSkillShelfChanges(() => requestDeferredSkillsRefresh())
  }, [rootPath, requestDeferredSkillsRefresh])

  const listedKey = JSON.stringify(folders)
  useEffect(() => {
    const root = rootPath
    if (!root) return
    const listed: string[] = JSON.parse(listedKey)
    return subscribeFileChanges((changes) => {
      perfMark('skill_layout.fs_change')
      const scopes = skillsScopesAffected(root, changes)
      if (!scopes) return
      if (!listed.some(folder => scanAffected(scopes, folder))) return
      perfMark('skill_layout.skills_change')
      requestDeferredSkillsRefresh()
    })
  }, [rootPath, listedKey, requestDeferredSkillsRefresh])
}
