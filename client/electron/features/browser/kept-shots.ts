// What the send's card shows of a file the app keeps, which the person cannot open any other way: a picture, a PDF's
// first page drawn where no program of it runs (doc-frames/pdf-pages.ts). For the person's card alone, in memory: never
// an AI, a log or the server. `screen` null: it could not be drawn, and the card says so.
import type { AttachedFile } from '../../../shared/browser-attach'
import type { PressShot } from '../../../shared/browser-line-writes'
import { readBrowserStopScreen } from '../../../shared/browser-operator-trail'
import type { PagesOfPdf } from '../doc-frames/pdf-pages'

const DRAW_MS = 8_000
const JPEG = 'data:image/jpeg;base64,'

export async function keptShots(files: readonly AttachedFile[], pagesOfPdf: PagesOfPdf | undefined, now: () => number = Date.now): Promise<PressShot[]> {
  const until = now() + DRAW_MS
  const shots: PressShot[] = []
  for (const file of files) {
    let base64: string | null = null
    if (file.type === 'image/jpeg') base64 = Buffer.from(file.bytes).toString('base64')
    else if (file.type === 'application/pdf') {
      const src = (await pagesOfPdf?.(file.bytes, until).catch(() => null))?.[0]?.src
      if (src?.startsWith(JPEG)) base64 = src.slice(JPEG.length)
    }
    shots.push({ name: file.name, screen: base64 === null ? null : readBrowserStopScreen({ mediaType: 'image/jpeg', base64 }) })
  }
  return shots
}
