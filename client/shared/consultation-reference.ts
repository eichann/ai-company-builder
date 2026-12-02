export interface ConsultationReference { id: string; title: string }
/** とまり's 「この件の相談」 (`tomari_consultations_about`, memo 62): its first consultation is drawn as the link to it. */
const MATTER_TOOLS = new Set(['mcp__acb_records__tomari_consultations_about', 'mcp__acb_records__tomari_hand_off'])

export function referenceFromTool(name: string, output: unknown): ConsultationReference | undefined {
  if (MATTER_TOOLS.has(name)) return matterReference(output, 0)
  if (name !== 'mcp__acb_consultations__read_consultation') return
  function read(value: unknown, depth: number): ConsultationReference | undefined {
    if (depth > 5) return
    if (typeof value === 'string') { try { return read(JSON.parse(value), depth + 1) } catch { return } }
    if (!value || typeof value !== 'object') return
    const obj = value as Record<string, unknown>
    if (typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(obj.id) && typeof obj.title === 'string' && typeof obj.content === 'string' && (obj.view === 'memo' || obj.view === 'messages')) return { id: obj.id, title: obj.title.slice(0, 200) }
    if (Array.isArray(value)) for (const item of value) { const ref = read(item, depth + 1); if (ref) return ref }
    for (const key of ['content', 'text', 'result']) { const ref = read(obj[key], depth + 1); if (ref) return ref }
  }
  return read(output, 0)
}

function matterReference(value: unknown, depth: number): ConsultationReference | undefined {
  if (depth > 5) return
  if (typeof value === 'string') { try { return matterReference(JSON.parse(value), depth + 1) } catch { return } }
  if (!value || typeof value !== 'object') return
  const obj = value as Record<string, unknown>
  if (Array.isArray(obj.consultations)) {
    const first = obj.consultations[0] as { id?: unknown; title?: unknown } | undefined
    const title = first && typeof first.title === 'object' && first.title ? (first.title as { outside?: unknown }).outside : undefined
    if (first && typeof first.id === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(first.id) && typeof title === 'string') return { id: first.id, title: title.slice(0, 200) }
    return
  }
  if (Array.isArray(value)) for (const item of value) { const ref = matterReference(item, depth + 1); if (ref) return ref }
  for (const key of ['content', 'text', 'result']) { const ref = matterReference(obj[key], depth + 1); if (ref) return ref }
}
