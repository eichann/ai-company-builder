import { useEffect, useState } from 'react'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { useFileVersion } from './useFileVersion'

/**
 * What `read` makes of a file, made again when the file changes on disk; undefined until the first answer. An answer about
 * how the file was before is dropped. `release` lets go of an answer no longer shown, and of a dropped one.
 */
export function useReadOfFile<T>(filePath: string, read: (filePath: string) => Promise<T>, release?: (answer: T) => void): T | undefined {
  const version = useFileVersion(filePath)
  const [answer, setAnswer] = useState<{ of: T }>()
  const latest = useLatestRef({ read, release })
  useEffect(() => {
    let left = false
    let mine: { of: T } | undefined
    void latest.current.read(filePath).then(of => {
      if (left) { latest.current.release?.(of); return }
      mine = { of }
      setAnswer(mine)
    })
    return () => { left = true; if (mine) latest.current.release?.(mine.of) }
  }, [filePath, version, latest])
  return answer?.of
}
