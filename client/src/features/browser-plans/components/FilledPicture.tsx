import { useState } from 'react'
import { Dialog, DialogCloseButton, DialogTitle } from '../../../shared/ui/Dialog'
import { FILLED_PICTURE_WORDS as W, type FilledPicture as Picture } from '../../../../shared/browser-filled-picture'

/** The site's page as the AI filled it, small on the card; a press shows it large. It is gone with the card's question. */
export function FilledPicture({ picture }: { picture: Exclude<Picture, null> | undefined }) {
  const [large, setLarge] = useState(false)
  if (!picture) return null
  if (picture === 'failed') return <p data-filled-picture="failed" className="mt-3 text-small text-text-muted">{W.failed}</p>
  const src = `data:${picture.screen.mediaType};base64,${picture.screen.base64}`
  return (
    <div data-filled-picture="" className="mt-3">
      <button type="button" aria-label={W.larger} title={W.larger} onClick={() => setLarge(true)}
        className="block max-w-full cursor-zoom-in rounded-control focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">
        <img src={src} alt={W.alt} className="max-h-40 w-auto max-w-full rounded-control border border-border" />
      </button>
      <p className="mt-1 text-small text-text-muted">{W.line(picture.missing)}</p>
      {large && (
        <Dialog onClose={() => setLarge(false)} labelledBy="filled-picture-title" size="lg">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle id="filled-picture-title">{W.alt}</DialogTitle>
            <DialogCloseButton onClick={() => setLarge(false)} />
          </div>
          <div className="mt-3 max-h-96 overflow-y-auto"><img src={src} alt={W.alt} className="w-full rounded-control border border-border" /></div>
        </Dialog>
      )}
    </div>
  )
}
