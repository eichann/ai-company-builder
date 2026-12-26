// How Claude Code reads the place in a built-in tool's input: for its hooks and approvals, and for a conversation's earlier calls. Pure.

/** Where a built-in tool's input names its place. */
const PLACE_FIELDS = ['file_path', 'path', 'notebook_path'] as const

/**
 * A built-in tool's input with its place as the tool reads it: Claude Code drops the white space around the whole path
 * (what `trim()` drops; measured on 2.1.354 and 2.1.358), and hands some hooks the path as it was written. White space
 * inside a path, and an app tool's input (`mcp__…`), stay.
 */
export function inputAsToolReads<T>(toolName: string, toolInput: T): T {
  if (!toolInput || typeof toolInput !== 'object' || toolName.startsWith('mcp__')) return toolInput
  const read = { ...toolInput } as Record<string, unknown>
  for (const field of PLACE_FIELDS) {
    const written = read[field]
    if (typeof written === 'string') read[field] = written.trim()
  }
  return read as T
}
