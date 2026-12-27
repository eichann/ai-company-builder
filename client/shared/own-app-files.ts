// The documents a member may open in the app they always use for them (Word, Excel, Pages…), by a press of their own.

/**
 * The one list: the editor's ［ふだんのアプリで開く］ and とまり's 「頼んだこと」 both read it. Never a kind that may hold macros
 * by its name (`.docm`, `.xlsm`, and the older `.doc`, `.xls`, `.ppt`), nor anything that runs or points elsewhere.
 */
export const OWN_APP_KINDS = ['docx', 'xlsx', 'pptx', 'pages', 'numbers', 'key'] as const
export type OwnAppKind = (typeof OWN_APP_KINDS)[number]

export function ownAppKind(name: string): OwnAppKind | null {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return OWN_APP_KINDS.find(kind => kind === ext) ?? null
}
