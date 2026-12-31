#!/usr/bin/env node
// これを外すと起きる事故：例外の一覧に1行足すだけで守りが通り、足した事を誰も数えない。
//
// Every exception list and baseline of the repository is declared in exceptions.json and counted here, from
// the files' text (nothing of the counted tree is executed). A pull request fails when a count is higher than
// on its base, unless the owner put the label APPROVAL_LABEL on it after its latest push.
//
//   node shared/guardrails/exceptions.mjs                              # print today's counts
//   node shared/guardrails/exceptions.mjs --base <ref>                 # also fail when one grew against <ref>
//   node shared/guardrails/exceptions.mjs --base <ref> --root <dir>    # CI: the base's copy of this script, run on <dir>
//
// The registry's `kept` entries are the other way round (guard tests, checked types): what each file of the base
// holds may not fall, a deleted or renamed file counting as none.
//
// Shrinking or removing an exception is always allowed. An id is counted at the places the base AND the head registry name,
// so moving a list is free, while pointing an id elsewhere or dropping it does not hide what stayed behind.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const APPROVAL_LABEL = 'exception-approved'
export const REGISTRY = 'shared/guardrails/exceptions.json'

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
/** Keys that explain an entry rather than allow something. */
const EXPLAINS = new Set(['why', 'reason', 'kind'])

let typescript
const ts = root => typescript ??= createRequire(path.join(root, 'server', 'package.json'))('typescript')

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })

/** A tree to count: a commit, or (rev undefined) the working tree. */
export function gitTree(root, rev) {
  return {
    read(file) {
      if (!rev) return fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), 'utf8') : undefined
      try { return git(root, ['show', `${rev}:${file}`]) } catch { return undefined }
    },
    grep(pattern, paths) {
      try {
        return git(root, ['grep', '-hoIP', '-e', pattern, ...(rev ? [rev] : []), '--', ...paths]).split('\n').filter(Boolean).length
      } catch (e) {
        if (e.status === 1) return 0 // nothing found
        throw e
      }
    },
    grepFiles(pattern, paths) {
      try {
        // One line per match: "<rev>:<path>\0<match>".
        const counts = {}
        for (const line of git(root, ['grep', '-ozIP', '-e', pattern, ...(rev ? [rev] : []), '--', ...paths]).split('\n').filter(Boolean)) {
          const file = line.slice(rev ? rev.length + 1 : 0, line.indexOf('\0'))
          counts[file] = (counts[file] ?? 0) + 1
        }
        return counts
      } catch (e) {
        if (e.status === 1) return {}
        throw e
      }
    },
  }
}

/** How much a written value allows: a number is itself, a list or map the sum of its parts, anything else one. */
export function weigh(value) {
  if (typeof value === 'number') return value
  if (Array.isArray(value)) return value.reduce((n, v) => n + weigh(v), 0)
  if (value && typeof value === 'object') return Object.entries(value).reduce((n, [k, v]) => n + (EXPLAINS.has(k) ? 0 : weigh(v)), 0)
  return 1
}

/** The written value of a declaration, as data `weigh` can read. Throws on what cannot be counted from the text. */
export function literalOf(text, name, fileName, root = HERE) {
  const t = ts(root)
  const source = t.createSourceFile(fileName, text, t.ScriptTarget.Latest, true)
  const declared = new Map()
  const visit = node => {
    if (t.isVariableDeclaration(node) && t.isIdentifier(node.name) && node.initializer) declared.set(node.name.text, node.initializer)
    t.forEachChild(node, visit)
  }
  visit(source)
  if (!declared.has(name)) return undefined
  const written = new RegExp(`\\b${name}(?:\\.(?:push|unshift|add|set|splice|concat)\\(|\\[[^\\]\\n]*\\]\\s*=(?!=))|Object\\.assign\\(\\s*${name}\\b`)
  if (written.test(text)) throw new Error(`${fileName}: ${name} is added to after it is declared: write every entry in the declaration`)

  const read = (node, top) => {
    while (t.isAsExpression(node) || t.isSatisfiesExpression?.(node) || t.isParenthesizedExpression(node)) node = node.expression
    if (t.isNumericLiteral(node)) return Number(node.text.replaceAll('_', ''))
    if (t.isArrayLiteralExpression(node)) return node.elements.map(e => read(e))
    if (t.isObjectLiteralExpression(node)) {
      return Object.fromEntries(node.properties.map((p, i) => {
        if (t.isSpreadAssignment(p)) throw new Error(`${fileName}: ${name} spreads another value: write its entries out`)
        const key = p.name && (t.isIdentifier(p.name) || t.isStringLiteralLike(p.name)) ? p.name.text : `#${i}`
        return [key, t.isPropertyAssignment(p) ? read(p.initializer) : 1]
      }))
    }
    if (t.isSpreadElement(node)) throw new Error(`${fileName}: ${name} spreads another value: write its entries out`)
    if (t.isNewExpression(node) && /^(Set|Map)$/.test(node.expression.getText())) return node.arguments?.length ? read(node.arguments[0], top) : []
    // ['a', 'b'].map(spell): as many as the written list.
    if (t.isCallExpression(node) && t.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'map') return read(node.expression.expression, top)
    // `a b c`.trim().split(/\s+/): a list written as words.
    const words = /^`([^`$]*)`\.trim\(\)\.split\(\/\\s\+\/\)$/.exec(node.getText())
    if (words) return words[1].trim().split(/\s+/).filter(Boolean)
    if (t.isIdentifier(node) && declared.has(node.text) && node.text !== name) return read(declared.get(node.text), top)
    if (top) throw new Error(`${fileName}: ${name} is not a list, map or number written out, so it cannot be counted`)
    return 1
  }
  return read(declared.get(name), true)
}

const dataLines = text => text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))

/** One place's counts in a tree: { '' : n } or, for `file key=n` baselines, one count per key. A missing place is nothing. */
export function countAt(tree, spec, root = HERE) {
  if (spec.how === 'grep') return { '': tree.grep(spec.pattern, spec.paths) }
  const text = tree.read(spec.file)
  if (text === undefined) return {}
  switch (spec.how) {
    case 'lines': {
      // With `amount`, a line that grants a number (`+100`) weighs that much.
      const grants = line => Number(spec.amount && new RegExp(spec.amount).exec(line)?.[1] || 1)
      return { '': dataLines(text).filter(l => !spec.match || new RegExp(spec.match).test(l)).reduce((n, l) => n + grants(l), 0) }
    }
    case 'kv': {
      const out = {}
      for (const line of dataLines(text)) {
        for (const [, key, n] of line.matchAll(/\s([\w-]+)=(\d+)/g)) out[key] = (out[key] ?? 0) + Number(n)
      }
      return out
    }
    case 'json': return { '': weigh(JSON.parse(text)) }
    case 'match': {
      const found = [...text.matchAll(new RegExp(spec.pattern, 'gm'))]
      if (!found.length) throw new Error(`${spec.file}: /${spec.pattern}/ finds nothing: the number moved (update ${REGISTRY})`)
      return { '': found.reduce((n, m) => n + Number(m[1]), 0) }
    }
    case 'literal': {
      let value = literalOf(text, spec.const, spec.file, root)
      if (value === undefined) return {}
      if (spec.keys) value = spec.keys.map(k => value[k] ?? {})
      return { '': weigh(value) }
    }
    default: throw new Error(`${REGISTRY}: unknown way to count "${spec.how}"`)
  }
}

const registryOf = tree => {
  const text = tree.read(REGISTRY)
  return text === undefined ? undefined : JSON.parse(text)
}

/** Every declared count of `tree`: { 'id' or 'id:key': n }, at the places `registry` names. */
export function countAll(tree, registry, root = HERE) {
  const out = {}
  for (const entry of registry.lists) {
    for (const [key, n] of Object.entries(countAt(tree, entry, root))) out[key ? `${entry.id}:${key}` : entry.id] = n
  }
  return out
}

/** What is higher in `head` than in `base`: [{ id, before, after }]. */
export function grownBetween(base, head, root = HERE) {
  const headRegistry = registryOf(head)
  if (!headRegistry) throw new Error(`${REGISTRY} is missing: it cannot be removed while it is what counts the exceptions`)
  const baseRegistry = registryOf(base)
  const places = new Map()
  for (const entry of [...(baseRegistry?.lists ?? []), ...headRegistry.lists]) {
    const { id, why, ...spec } = entry
    places.set(id, (places.get(id) ?? new Map()).set(JSON.stringify(spec), spec))
  }
  const grown = []
  const kept = new Set(headRegistry.lists.map(e => e.id))
  for (const [id, specs] of places) {
    const sum = tree => {
      const total = {}
      for (const spec of specs.values()) for (const [k, n] of Object.entries(countAt(tree, spec, root))) total[k] = (total[k] ?? 0) + n
      return total
    }
    const before = sum(base)
    const after = sum(head)
    for (const [key, n] of Object.entries(after)) {
      const was = before[key] ?? 0
      const name = key ? `${id}:${key}` : id
      if (n > was) grown.push({ id: name, before: was, after: n })
      else if (!kept.has(id) && n > 0) grown.push({ id: `${name}（一覧は残っているのに数える対象から外した）`, before: was, after: n })
    }
  }
  // Read with the base's entries, so dropping or narrowing one in the same change does not hide what left.
  for (const entry of baseRegistry?.kept ?? []) {
    const after = head.grepFiles(entry.pattern, entry.paths)
    for (const [file, n] of Object.entries(base.grepFiles(entry.pattern, entry.paths))) {
      if ((after[file] ?? 0) < n) grown.push({ id: `${entry.id}:${file}`, before: n, after: after[file] ?? 0, fell: true })
    }
  }
  // A list declared "not an exception" is no longer counted, so declaring one is itself an exception.
  if (baseRegistry) {
    const before = baseRegistry.notExceptions.length
    const after = headRegistry.notExceptions.length
    if (after > before) grown.push({ id: 'not-exception-declarations', before, after })
  }
  return grown
}

/**
 * The owner's mark: the label is on the pull request now, and was last put there after this CI run was made,
 * that is after the latest push (re-running a failed job keeps the run's creation time). Server times only.
 */
export function approvalStands({ labels, events, runCreatedAt, owner }) {
  if (!labels.includes(APPROVAL_LABEL) || !runCreatedAt || !owner) return false
  const last = events.filter(e => e.event === 'labeled' && e.label?.name === APPROVAL_LABEL)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).at(-1)
  return !!last && last.actor?.login === owner && Date.parse(last.created_at) > Date.parse(runCreatedAt)
}

function approvedOnGitHub(env) {
  const { GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_OWNER: owner, PR_NUMBER: pr, GITHUB_RUN_ID: run } = env
  if (!repo || !pr || !run) return false
  const api = (...args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))
  return approvalStands({
    owner,
    labels: api(`repos/${repo}/issues/${pr}/labels?per_page=100`).map(l => l.name),
    events: api('--paginate', '--slurp', `repos/${repo}/issues/${pr}/events?per_page=100`).flat(),
    runCreatedAt: api(`repos/${repo}/actions/runs/${run}`).created_at,
  })
}

function main(argv) {
  const option = name => argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined
  const root = path.resolve(option('--root') ?? HERE)
  const head = gitTree(root)
  const base = option('--base')
  if (!base) {
    for (const [id, n] of Object.entries(countAll(head, registryOf(head), root))) console.log(`${String(n).padStart(6)}  ${id}`)
    return 0
  }
  git(root, ['rev-parse', '--verify', `${base}^{commit}`]) // a base that does not resolve must not read as "everything is new"
  const grown = grownBetween(gitTree(root, base), head, root)
  if (!grown.length) {
    console.log('exceptions: none grew')
    return 0
  }
  const lines = grown.map(g => `${g.fell ? '守りが減りました ' : '例外が増えました '}${g.id}: ${g.before} → ${g.after}`)
  if (approvedOnGitHub(process.env)) {
    console.log(`guards weakened, approved by the label ${APPROVAL_LABEL}:\n${lines.join('\n')}`)
    return 0
  }
  for (const l of lines) console.error(`::error::${l}`)
  console.error(`例外は増やさず、守りの試験は減らさずに直してください。それでも要る時はオーナーが決めます：オーナーが PR にラベル ${APPROVAL_LABEL} を付けて「Re-run failed jobs」を押します（push の後に付けた物だけ有効。係はこのラベルを付けません）。`)
  return 1
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) process.exit(main(process.argv.slice(2)))
