import type { BridgeUiOpenArgs } from '../../../shared/plugin-bridge-ops'

/**
 * What a screen's `ui.open` of a consultation runs. With a quote (`consult.open`): `chat.openAbout`, which waits for the
 * person's words — never `chat.consultAbout`, whose first message starts the AI. Without: the consultation about the
 * record when the person has it as a やること (its title known), else the record.
 */
export function consultationCommand(target: Extract<BridgeUiOpenArgs, { target: 'consultation' }>, title: string | undefined):
  | { id: 'chat.openAbout'; args: { recordId: string; quote: { source: string; text: string } } }
  | { id: 'chat.consultAbout'; args: { recordId: string; title: string } }
  | { id: 'record.open'; args: { recordId: string } } {
  if (target.quote) return { id: 'chat.openAbout', args: { recordId: target.recordId, quote: target.quote } }
  return title ? { id: 'chat.consultAbout', args: { recordId: target.recordId, title } } : { id: 'record.open', args: { recordId: target.recordId } }
}
