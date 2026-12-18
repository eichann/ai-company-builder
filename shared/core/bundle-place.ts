/**
 * Where what is made for a member belongs: the default department, and what their AI may not make.
 *
 * `defaultBundleFolder` — which department a new 案件・プロジェクト belongs to by default (owner decision 2026-11-06,
 * records.md "A task and its 案件・プロジェクト"): the creator's own department (所属), whoever makes
 * it — the app's 「新しい〇〇にする」 and the AI's create. One copy for the server and the app.
 *
 * - The creator belongs to the department on screen → that one.
 * - The creator belongs to others → the first of them in the tabs' order.
 * - The creator belongs to none (an owner, say), or it is not known → the department on screen
 *   (null = 全社, the whole company).
 *
 * `aiMayPlace` — the member's AI never makes what the whole company sees (records.md "The AI never makes it
 * company-wide", owner decision 2026-12-11).
 *
 * Pure: imports nothing outside shared/core.
 */
import { pathKey } from './paths'

export interface BundleDepartment {
  id: string
  folder: string
}

export function defaultBundleFolder(input: {
  /** The company's departments in the tabs' order. */
  departments: readonly BundleDepartment[]
  /** The ids of the departments the creator belongs to; null = not known. */
  mine: readonly string[] | null
  /** The folder of the department on screen; null = 全社. */
  onScreen: string | null
}): string | null {
  const mine = new Set(input.mine ?? [])
  const own = input.departments.filter(d => mine.has(d.id))
  if (own.length === 0) return input.onScreen
  if (input.onScreen !== null && own.some(d => pathKey(d.folder) === pathKey(input.onScreen as string))) return input.onScreen
  return own[0].folder
}

/** Where a new record is read: one person's, a list's, a folder's, or — all null — the whole company's. */
export interface MadePlace {
  folder: string | null
  personalOwner: string | null
  members: readonly string[] | null
  /** A file record's path: read where its file is, never the whole company's. */
  path?: string | null
}

const companyWide = (p: MadePlace): boolean => !p.folder && !p.path && p.personalOwner === null && p.members === null

/**
 * May the member's AI make a record at `place`? Anything but the whole company; that too only where a person already
 * chose the whole company: for a record made for `source` (the 案件 it follows, the meeting it comes from) that is
 * company-wide, or of a business plugin whose 「見られる人」 an owner / admin set to the whole company (`typeForEveryone`,
 * owner decision 2026-12-12; an audience of departments, groups or people does not count). Judged on where the record
 * would end up, whatever the app or the AI said (`place`, `defaultPlace`, nothing).
 */
export function aiMayPlace(place: MadePlace, source: MadePlace | null, typeForEveryone = false): boolean {
  return !companyWide(place) || typeForEveryone || (source !== null && companyWide(source))
}
