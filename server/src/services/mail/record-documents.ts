/**
 * Which document of which plugin a mail's record gives (a quote made of a deal), and the PDF's name. The page itself is
 * made by the plugin's document as its screen gets it (`compute.document`, handed in at wiring): what may be read and how
 * the amounts are computed is decided there alone.
 *
 * To take the feature out: this file, `ask` on the attachments' route and `MailAttachment.record`.
 */
import { ATTACHMENT_LIMITS } from '../../../shared/core/mail'
import type { PluginManifest } from '../../../shared/core/plugins'

export interface DocumentPlugin { id: string; version: string; manifest: PluginManifest }
interface Found { plugin: DocumentPlugin; name: string; label: string }

/**
 * The one document of a record of `type` that is asked for, by its name or its label (left out: the only one there is).
 * `null`: the record gives none; else the ones to choose from.
 */
export function documentAsked(plugins: readonly DocumentPlugin[], type: string, ask: { document?: string; plugin?: string }): Found | { choose: string } | null {
  const all = plugins.filter(p => ask.plugin === undefined || p.id === ask.plugin)
    .flatMap(plugin => Object.entries(plugin.manifest.documents ?? {}).filter(([, d]) => d.type === type).map(([name, d]) => ({ plugin, name, label: d.label })))
  if (all.length === 0) return null
  const wanted = ask.document === undefined ? all : all.filter(d => d.name === ask.document || d.label === ask.document)
  return wanted.length === 1 ? wanted[0] : { choose: all.map(d => `「${d.label}」（${d.name}）`).join('・') }
}

const PDF = '.pdf'
/** 「見積書_〇〇様.pdf」: no character that would cut the name or that a computer refuses. */
export const documentFileName = (name: string) => `${[...name.replace(/[\\/:*?"<>|]/g, '_')].slice(0, ATTACHMENT_LIMITS.name - PDF.length).join('')}${PDF}`
