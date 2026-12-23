/**
 * The released contract of the business operations, written from the operations list (services/operations/
 * registry.ts) into shared/types/operations-contract.json. The test (tests/unit/operations-contract.test.ts) fails
 * when the list and the copy differ; CI compares the copy with the base commit's (shared/guardrails/
 * operations-contract.mjs), so a change released apps cannot read fails there.
 *
 *   pnpm tsx tests/helpers/operations-contract.ts --update   # write the copy after an operation changed
 */
import { z } from 'zod'
import { readFileSync, writeFileSync } from 'fs'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { OPERATIONS } from '../../src/services/operations/registry'
import { answerShapes } from './operation-answers'
import { PLUGIN_BRIDGE_REFUSED } from '../../shared/types/plugin-bridge'

export const CONTRACT_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../shared/types/operations-contract.json')

let shapes: ReturnType<typeof answerShapes> | null = null

export function contractNow() {
  const answers = shapes ??= answerShapes(OPERATIONS.map(o => o.name))
  return {
    operations: OPERATIONS.map(o => ({
      name: o.name,
      kind: o.kind,
      surfaces: [...o.surfaces],
      input: z.toJSONSchema(o.input, { io: 'input', unrepresentable: 'any' }),
      output: o.output,
      // Its fields: which are there, and what kind of value each is (a new one is fine; one gone or changed is not).
      answer: answers[o.name],
      // The door's one refusal; past it, the operation's own service may answer its own (VERSION_CONFLICT, NOT_ALLOWED…).
      refusals: [PLUGIN_BRIDGE_REFUSED.code],
    })),
  }
}

/** One line per value kind and per list of names, so a field added or gone reads as one line of the diff. */
export const contractText = () => JSON.stringify(contractNow(), null, 2)
  .replace(/\{\s+"type": "(\w+)"(?:,\s+("only": \w+))?\s+\}/g, (_, type: string, only?: string) => `{ "type": "${type}"${only ? `, ${only}` : ''} }`)
  .replace(/"required": \[([^\]]*)\]/g, (_, names: string) => `"required": [${names.trim().replace(/\s+/g, ' ')}]`) + '\n'
export const committedText = () => readFileSync(CONTRACT_FILE, 'utf8')

if (process.argv.includes('--update')) {
  writeFileSync(CONTRACT_FILE, contractText())
  console.log(`written ${CONTRACT_FILE}`)
}
