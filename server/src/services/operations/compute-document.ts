/**
 * `compute.document`: one of the plugin's `documents` (a quote…) filled from a record the caller reads now, its amounts
 * computed by the plugin's 業務の関数 (shared/core/plugin-documents-declaration.ts). The caller names the record and the
 * document, never a value. Writes nothing: the app keeps the page on the person's PC (a screen asks `documents.make`),
 * or puts it on a mail draft, which the server fills again at the send.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'compute.document',
  source: 'compute',
  kind: 'compute',
  surfaces: ['bridge', 'outboundMail'],
  input: z.object({ recordId: z.string(), document: z.string() }).strict(),
  output: { status: 200, shape: 'FilledDocument' },
  run: (tools, input) => tools.document(input),
})
