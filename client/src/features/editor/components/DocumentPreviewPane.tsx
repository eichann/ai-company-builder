import { useMemo, useState, type ReactNode } from 'react'
import { previewedKind, type DocumentPreviewResult } from '../../../../shared/document-preview'
import { openDocumentPreview } from '../api'
import { previewFrameDocument, previewNotes } from '../documentPreviewFrame'
import { fileNameOf } from '../fileKinds'
import { useReadOfFile } from '../hooks/useReadOfFile'
import { NotTextPane } from './EditorNotices'

type Shown = Extract<DocumentPreviewResult, { ok: true }>

/** A file that is not text: drawn to be read when it is a kind that can be, else where it is and that it cannot be shown. Give it a key per file. */
export function NotText({ filePath, where, missing }: { filePath: string; where: string; missing: boolean }) {
  const otherwise = <NotTextPane where={where} missing={missing} />
  return !missing && previewedKind(fileNameOf(filePath)) ? <DocumentPreview filePath={filePath} otherwise={otherwise} /> : otherwise
}

const draw = (filePath: string): Promise<DocumentPreviewResult> => openDocumentPreview(filePath).catch(() => ({ ok: false, reason: 'none' }))

function DocumentPreview({ filePath, otherwise }: { filePath: string; otherwise: ReactNode }) {
  const result = useReadOfFile(filePath, draw)
  if (!result) return <div className="h-full flex items-center justify-center text-body text-text-muted">読み込んでいます</div>
  return result.ok ? <Pages shown={result} /> : otherwise
}

function Pages({ shown }: { shown: Shown }) {
  const [chosen, setChosen] = useState(0)
  // The file may have fewer sheets than before.
  const at = Math.min(chosen, shown.parts.length - 1)
  const part = shown.parts[at]
  const frame = useMemo(() => previewFrameDocument(part.html), [part])
  const notes = previewNotes(shown.kind, part)

  return (
    <div className="h-full flex flex-col" data-testid="document-preview">
      <p className="flex-shrink-0 px-4 py-1.5 border-b border-border text-caption text-text-muted">
        {shown.kind === 'xlsx' ? '見るだけの表示です。グラフは出ません。日付は「月/日/年」で出ることがあります' : '見るだけの表示です。見た目が少し違うことがあります'}
      </p>
      {notes.length > 0 && (
        <div role="status" className="flex-shrink-0 px-4 py-1.5 border-b border-warning-border bg-warning-bg text-caption text-warning-text">
          {notes.map(note => <p key={note}>{note}</p>)}
        </div>
      )}
      {/* sandbox stands before srcdoc: nothing of the document is ever read without it. */}
      <iframe sandbox="" title="ファイルの中身" srcDoc={frame} className="flex-1 min-h-0 w-full border-0" />
      {shown.parts.length > 1 && (
        <div role="tablist" aria-label="シート" className="flex-shrink-0 flex overflow-x-auto border-t border-border bg-surface-sunken">
          {shown.parts.map((sheet, i) => (
            <button key={i} type="button" role="tab" aria-selected={i === at} onClick={() => setChosen(i)}
              className={`flex-shrink-0 px-3 py-1.5 text-caption ${i === at ? 'bg-surface-raised text-text font-medium' : 'text-text-muted hover:text-text'}`}>
              {sheet.name}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
