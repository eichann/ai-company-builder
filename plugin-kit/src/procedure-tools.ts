/**
 * What a step's procedure tells its AI to use and the AI does not have. Only a name written as code (`…`, outside a
 * code block) is read, and never one that is also a field, a state or a choice of the plugin's types: an ordinary word
 * of the sentence is not taken for a tool.
 *
 * An `ai_turn` step's AI has exactly what the step declares (client/shared/ai-turn-steps/plugin.ts). A step a person
 * starts runs as that person's ordinary consultation, which has more: there only what no AI has (a screen's operation), a
 * 業務の関数 the step does not name (`computes`) and an action or operation that does not exist are refused.
 */
import type { Finding } from './checker'
import { BRIDGE_OPS, computeOfTool, computeToolName, reaches, stepMayCompute, stepRunMayWrite, type PluginManifest, type TypeDefinition } from './contract'
import { CONSULTATION_TOOLS, STEP_TOOL_MEANINGS } from './reference-meanings'

const own = <T>(o: Record<string, T> | undefined, k: string): T | null => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null)

/** The names written as code, each with its line: `name`, `name(…)`, with or without the MCP server in front. */
export function codeNames(text: string): Array<{ name: string; line: number }> {
  const out: Array<{ name: string; line: number }> = []
  let fenced = false
  text.split('\n').forEach((l, i) => {
    if (/^\s*(?:```|~~~)/.test(l)) { fenced = !fenced; return }
    if (fenced) return
    for (const m of l.matchAll(/`(?:mcp__[a-z_]+?__)?([A-Za-z][\w.-]*)(?:\([^`]*\))?`/g)) out.push({ name: m[1], line: i + 1 })
  })
  return out
}

export function procedureFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>, steps: Record<string, string>): Finding[] {
  const dataWords = new Set(Object.values(types).flatMap(t => [
    ...t.states, ...Object.entries(t.fields).flatMap(([n, f]) => [n, ...(f.options ?? [])]),
  ]))
  const everyTool = new Set([...CONSULTATION_TOOLS, ...Object.values(STEP_TOOL_MEANINGS).flatMap(m => m.tools)])
  const out = new Map<string, Finding>()
  for (const [sname, step] of Object.entries(manifest.steps)) {
    const file = step.procedure.default
    const alone = step.start === 'ai_turn'
    // `web_research` is both a consultation's tool and the word a step declares.
    const has = new Set([...step.tools, ...step.tools.flatMap(t => STEP_TOOL_MEANINGS[t]?.tools ?? [])])

    const problem = (name: string): string | null => {
      if (dataWords.has(name)) return null
      // By its own name, or by its tool's.
      const asked = own(manifest.compute, name) ? name : computeOfTool(name, manifest.id)
      if (asked !== null) {
        if (!own(manifest.compute, asked)) return `業務の関数「${asked}」は plugin.yaml の compute にありません`
        return stepMayCompute(step, asked) ? null : `手順「${step.label}」の AI は業務の関数「${asked}」を呼べません。plugin.yaml のこの手順に computes: [${asked}] を書き、tools に records を入れてください`
      }
      if (BRIDGE_OPS.includes(name)) return `「${name}」は画面の操作で、手順の AI の道具ではありません（AI の道具は acb-kit reference step で見られます）`
      const [, prefix, rest] = /^([a-z][a-z0-9_-]*?)__([a-z]\w*)$/.exec(name) ?? []
      if (prefix === manifest.id) {
        if (alone && !step.tools.includes('plugin_operations')) return `「${name}」を使うには、手順「${step.label}」の tools に plugin_operations が要ります`
        return own(manifest.uses?.operations, rest) || own(manifest.calls, rest) ? null : `つなぎ先の操作「${rest}」は plugin.yaml にありません`
      }
      const type = prefix ? own(types, prefix) : null
      if (type) {
        const action = own(type.actions, rest)
        if (!action) return `型「${prefix}」に操作「${rest}」はありません`
        if (!alone) return null
        if (!step.tools.includes('records')) return `「${name}」を使うには、手順「${step.label}」の tools に records が要ります`
        if (!stepRunMayWrite(step, { kind: 'action', type: prefix, action: rest })) {
          return step.actions ? `手順「${step.label}」の actions に「${prefix}.${rest}」がありません（自動で進む時、AI が押せるのは actions に書いた操作だけです）`
            // A `when` step always says its actions (its declaration requires them), so this is a state step's.
            : `手順「${step.label}」の AI が押せるのは、型「${step.for?.type ?? ''}」の操作だけです（「${prefix}」の操作は、actions に書いた時だけ押せます）`
        }
        return action.who.includes('ai') && reaches(action, { from: 'run', by: 'ai' }) ? null : `操作「${rest}」は AI が押せません（who に ai、via に run が要ります。人が押す操作なら、手順書には書かないでください）`
      }
      if (alone && step.creates && (name === 'records_create' ? step.creates.length === 0 : name === 'decisions_record' && !step.creates.includes('decision'))) {
        return `手順「${step.label}」の creates では、道具「${name}」で作れる型がありません。creates に型を足すか、手順書から外してください`
      }
      if (alone && everyTool.has(name) && !has.has(name)) {
        const by = Object.entries(STEP_TOOL_MEANINGS).filter(([, m]) => m.tools.includes(name)).map(([t]) => t)
        return `手順「${step.label}」の AI は道具「${name}」を持っていません（${by.length ? `plugin.yaml の tools に ${by.join(' か ')} を足すか、手順書から外してください` : '自動で進む手順では使えない道具です。手順書から外してください'}）`
      }
      return null
    }
    for (const c of step.computes ?? []) {
      if (computeToolName(manifest.id, c) !== null) continue
      const where = `plugin.yaml: steps.${sname}.computes`
      out.set(`${where} ${c}`, { rule: 'procedure-tool', severity: 'error', where, message: `業務の関数「${c}」は名前が長く、AI の道具になりません。プラグインの id と合わせて 57 文字までにしてください` })
    }
    for (const { name, line } of codeNames(own(steps, file) ?? '')) {
      const message = problem(name)
      if (message) out.set(`${sname} ${file}:${line} ${name}`, { rule: 'procedure-tool', severity: 'error', where: `${file}:${line}`, message })
    }
  }
  return [...out.values()]
}
