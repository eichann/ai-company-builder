// While the last company is reopened after sign-in: usually a moment, so only the spinner; when it takes longer
// (git is busy), what is going on and a way to choose a company instead.
import { useEffect, useState } from 'react'
import { SpinnerGap } from '@phosphor-icons/react'

const SAY_AFTER_MS = 1_500

export function ReopeningScreen({ onChoose }: { onChoose: () => void }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SAY_AFTER_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div className="h-full bg-editor-bg flex flex-col items-center justify-center gap-4">
      <SpinnerGap size={48} className="animate-spin text-primary" />
      {slow && (
        <>
          <p role="status" className="text-text-muted">前回の会社を開いています…</p>
          <button onClick={onChoose} className="text-body text-text-muted hover:text-text transition-colors">会社を選ぶ</button>
        </>
      )}
    </div>
  )
}
