import React, { useState } from 'react'
import { Warning } from '@phosphor-icons/react'
import { useFileVersion } from '../hooks/useFileVersion'
import { useReadOfFile } from '../hooks/useReadOfFile'
import { localFileUrl } from '../../../../shared/local-file-url'
import { localVideoUrl } from '../../../../shared/video-files'
import { openVideoInOtherApp, readFileBinary } from '../api'
import { Button } from '../../../shared/ui/primitives'

/**
 * An image from the company folder. Its `local-file://` URL carries the
 * file's version (bumped by every watcher event for it), so a file rewritten
 * or replaced under the same name shows at once instead of the cached copy.
 */
export function LocalImage({ filePath, alt, className, ...rest }: { filePath: string } & Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'>) {
  const version = useFileVersion(filePath)
  const src = localFileUrl(filePath, version)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  if (failedSrc === src) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-gray-400 dark:text-zinc-500" role="img" aria-label={alt}>
        <Warning size={14} />
        画像を表示できません（削除されたか、読み込めません）
      </span>
    )
  }
  return <img {...rest} src={src} alt={alt} className={className} onError={() => setFailedSrc(src)} />
}

/** The PDF as a URL of its own; null when it is not there. */
async function pdfUrl(filePath: string): Promise<string | null> {
  const buffer = await readFileBinary(filePath)
  return buffer ? URL.createObjectURL(new Blob([buffer], { type: 'application/pdf' })) : null
}
const letGo = (url: string | null) => { if (url) URL.revokeObjectURL(url) }

export function PdfPreview({ filePath }: { filePath: string }) {
  const url = useReadOfFile(filePath, pdfUrl, letGo)

  if (url === null) {
    return (
      <div className="h-full flex items-center justify-center gap-1.5 text-gray-400 dark:text-zinc-500 text-sm">
        <Warning size={16} />
        PDFを表示できません（削除されたか、読み込めません）
      </div>
    )
  }

  if (!url) {
    return (
      <div className="h-full flex items-center justify-center text-gray-400 dark:text-zinc-500 text-sm">
        読み込んでいます
      </div>
    )
  }

  return (
    <iframe
      src={`${url}#toolbar=1`}
      className="w-full h-full border-0"
    />
  )
}

/**
 * A video from the company folder (files-and-editor.md "Videos"): the player's own controls, never
 * started by itself, streamed by `acb-media://` (only the parts the player asks for). A file the
 * player cannot read (a codec Chromium lacks, such as ProRes) says so and offers the OS's own app.
 */
export function VideoPreview({ filePath }: { filePath: string }) {
  const version = useFileVersion(filePath)
  const src = localVideoUrl(filePath, version)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)
  const name = filePath.split('/').pop() || ''

  if (failedSrc === src) {
    const openElsewhere = async () => {
      const result = await openVideoInOtherApp(filePath)
      setOpenError(result.success ? null : 'ほかのアプリで開けませんでした。入っているフォルダから開いてみてください。')
    }
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 p-6 text-center text-body text-text-muted">
        <p className="flex items-center gap-1.5">
          <Warning size={16} />
          この動画はアプリの中では再生できません（動画の形式が対応していないか、ファイルが読み込めません）。
        </p>
        <Button type="button" onClick={() => void openElsewhere()}>ほかのアプリで開く</Button>
        {openError && <p role="alert" className="text-small text-danger-text">{openError}</p>}
      </div>
    )
  }

  return (
    <div className="h-full flex items-center justify-center overflow-hidden bg-surface-sunken">
      <video
        key={src}
        src={src}
        controls
        preload="metadata"
        aria-label={name}
        className="max-w-full max-h-full"
        onError={() => setFailedSrc(src)}
      />
    </div>
  )
}
