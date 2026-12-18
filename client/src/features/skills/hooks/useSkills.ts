import { useState, useEffect, useCallback, useRef } from 'react'
import type { Skill, SkillPlace } from '../model'
import { listSkills } from '../api'

interface UseSkillsOptions {
  rootPath: string
  /**
   * The places listed, in order (design memo 2026-12-11 §3-4: 全社 and the member's departments on this PC). Compared by
   * their folders and names, so a new array with the same places does not read again.
   */
  places: readonly SkillPlace[]
}

interface UseSkillsResult {
  skills: Skill[]
  /** Delivered rule files not placed: the member has a file of that name. */
  ruleClashes: string[]
  isLoading: boolean
  error: string | null
  /** Rescan now, bypassing the main process's short cache (file events, sync, the member's own change). */
  refresh: () => Promise<void>
}

const placesKey = (places: readonly SkillPlace[]) => JSON.stringify(places.map(p => [p.id, p.folder, p.name]))

export function useSkills({ rootPath, places }: UseSkillsOptions): UseSkillsResult {
  const [skills, setSkills] = useState<Skill[]>([])
  const [ruleClashes, setRuleClashes] = useState<string[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Only the latest request may set the list (a forced rescan can finish
  // after a department switch started another one).
  const requestRef = useRef(0)
  const key = placesKey(places)

  const loadSkills = useCallback(async (force: boolean) => {
    const request = ++requestRef.current
    const listed: Array<[string, string, string]> = JSON.parse(key)
    if (!rootPath || listed.length === 0) {
      setSkills([])
      return
    }

    // A background rescan keeps the current list on screen (no loading flash
    // on every file event); only a view switch shows the loading state.
    if (!force) setIsLoading(true)
    setError(null)

    try {
      // One scan per place (main caches each); a place that fails leaves the others listed.
      const results = await Promise.all(listed.map(([id, folder, name]) => listSkills(rootPath, folder, id, name, { force })
        .catch((err: unknown) => ({ success: false as const, skills: [], error: err instanceof Error ? err.message : 'Unknown error', ruleClashes: undefined }))))
      if (request !== requestRef.current) return

      const mappedSkills: Skill[] = results.flatMap(result => (result.success ? result.skills : []).map(skill => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        departmentId: skill.departmentId,
        group: skill.group,
        isPrivate: skill.isPrivate,
        isNurturing: skill.isNurturing,
        shelf: skill.shelf,
        shelfPublish: skill.shelfPublish,
        shelfRequest: skill.shelfRequest,
        shelfBackup: skill.shelfBackup,
        skillPath: skill.skillPath,
        files: skill.files,
      })))
      setSkills(mappedSkills)
      setRuleClashes(results.find(r => r.success)?.ruleClashes ?? [])
      const failed = results.find(r => !r.success)
      if (failed) setError(failed.error || 'Failed to load skills')
    } catch (err) {
      if (request !== requestRef.current) return
      setError(err instanceof Error ? err.message : 'Unknown error')
      setSkills([])
    } finally {
      if (request === requestRef.current) setIsLoading(false)
    }
  }, [rootPath, key])

  // A plain view switch may reuse the cached scan.
  useEffect(() => {
    void loadSkills(false)
  }, [loadSkills])

  const refresh = useCallback(() => loadSkills(true), [loadSkills])

  return {
    skills,
    ruleClashes,
    isLoading,
    error,
    refresh,
  }
}
