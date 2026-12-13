/**
 * What leans on each interface (型の型, `INTERFACES`), and what a proposed change of them would break
 * (design 「型の型の影響一覧」 2026-12-12, records.md "Interface inventory"). Pure: the server's read-only
 * tool (`server/src/cli/interface-usage.ts`) feeds it a company's types in force and its installed plugins'
 * peeks; the inventory test (`server/tests/unit/interface-inventory.test.ts`) feeds it the core types and
 * the code's call sites and compares `interfaceInventoryLines` with `interface-inventory.txt`.
 *
 * Everything is keyed by the interface's name first — its name now (`canonicalInterface`), whatever older
 * name a definition, a plugin or the code still writes — so a later rename of an interface (design
 * 2026-12-13, Work / Actor / Artifact: `INTERFACE_ALIASES`) is a change of data here, not of these functions.
 *
 * What leans on an interface besides a type claiming it (`implements`):
 * - a link whose target is the interface (`targetIsInterface`);
 * - a `who` / `who_fallback` / `who_unless` entry `link:<link>.<field>` naming a field the interface
 *   promises — also on a type that claims nothing (core `decision`): dropping the field breaks the action
 *   even though every claiming type still parses;
 * - an installed business plugin's `ui.peek.implements` (its screen lists nothing once the interface goes);
 * - code (`implementsInterface` call sites and interface names written in code).
 * A **known** list, not a proof: code that reads only a promised field's name (`identity.ts` reading
 * `domain`) is not found.
 */
import { canonicalInterface, interfaceNames, interfaceProblems, linkPersonWho, type InterfaceDef, type TypeDefinition } from './record-types'

/** One type's link that targets an interface. */
export interface InterfaceLinkUse { type: string; link: string }
/** One action's who-entry naming a field of an interface (`link:<link>.<field>`). */
export interface InterfaceWhoUse { type: string; action: string; link: string; field: string }

/** What leans on one interface in a set of types. */
export interface InterfaceUsage {
  /** Types that claim it (`implements`). */
  claimedBy: string[]
  /** Links that target it. */
  links: InterfaceLinkUse[]
  /** Actions whose who-entries name one of its fields. */
  who: InterfaceWhoUse[]
}

/** An installed business plugin's peek (`ui.peek`), named by plugin and version. */
export interface InterfacePeekUse { plugin: string; version: string; interface: string }

type Types = Iterable<TypeDefinition>

const sortBy = <T>(xs: T[], key: (x: T) => string): T[] => xs.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))

/** Every who-entry of an action that may name a linked interface's field (`who`, `who_fallback`, `who_unless`'s keys). */
function whoEntries(action: TypeDefinition['actions'][string]): string[] {
  return [...new Set([...action.who, ...(action.whoFallback ?? []), ...Object.keys(action.whoUnless ?? {})])]
}

/** Who-entries of `def` that name a field of an interface through an interface link. */
function interfaceWho(def: TypeDefinition): Array<InterfaceWhoUse & { interface: string }> {
  const out: Array<InterfaceWhoUse & { interface: string }> = []
  for (const [action, a] of Object.entries(def.actions)) {
    for (const w of whoEntries(a)) {
      const lp = linkPersonWho(w)
      const l = lp ? def.links[lp.link] : undefined
      if (lp && l?.targetIsInterface) out.push({ type: def.name, action, link: lp.link, field: lp.field, interface: canonicalInterface(l.target) })
    }
  }
  return out
}

/**
 * What leans on each interface in `types`: every interface of `INTERFACES` (empty when nothing does), and
 * any other name a stored definition still claims or links to (a definition older than a change).
 */
export function interfaceUsage(types: Types): Record<string, InterfaceUsage> {
  const out: Record<string, InterfaceUsage> = {}
  const of = (name: string) => (out[name] ??= { claimedBy: [], links: [], who: [] })
  for (const name of interfaceNames()) of(name)
  for (const def of types) {
    for (const i of def.implements) of(canonicalInterface(i)).claimedBy.push(def.name)
    for (const [link, l] of Object.entries(def.links)) if (l.targetIsInterface) of(canonicalInterface(l.target)).links.push({ type: def.name, link })
    for (const { interface: i, ...use } of interfaceWho(def)) of(i).who.push(use)
  }
  for (const u of Object.values(out)) {
    u.claimedBy.sort()
    sortBy(u.links, x => `${x.type}.${x.link}`)
    sortBy(u.who, x => `${x.type}.${x.action}.${x.link}.${x.field}`)
  }
  return out
}

/** What a proposed set of interfaces would break in `types` (and the peeks given). */
export interface InterfaceImpact {
  /** Types that would no longer keep the promise of an interface they claim, and why (`interfaceProblems`). */
  broken: Array<{ type: string; interface: string; problems: string[] }>
  /** Links whose target interface would be gone. */
  links: Array<InterfaceLinkUse & { interface: string }>
  /** Who-entries whose interface would be gone, or whose field would be gone or no longer a person. */
  who: Array<InterfaceWhoUse & { interface: string }>
  /** Installed plugins' peeks whose interface would be gone. */
  peeks: InterfacePeekUse[]
}

/**
 * What changing `INTERFACES` to `proposed` would break: claiming types that no longer keep a promise
 * (a field added or changed, an option or final states asked for, the interface gone), links and
 * who-entries that would point at nothing, and peeks of installed plugins. What keeps working is not listed.
 */
export function interfaceImpact(types: Types, proposed: Readonly<Record<string, InterfaceDef>>, peeks: readonly InterfacePeekUse[] = []): InterfaceImpact {
  const has = (name: string) => Object.prototype.hasOwnProperty.call(proposed, canonicalInterface(name))
  const out: InterfaceImpact = { broken: [], links: [], who: [], peeks: [] }
  for (const def of types) {
    for (const i of def.implements) {
      const problems = interfaceProblems(i, def, proposed)
      if (problems.length > 0) out.broken.push({ type: def.name, interface: canonicalInterface(i), problems })
    }
    for (const [link, l] of Object.entries(def.links)) if (l.targetIsInterface && !has(l.target)) out.links.push({ type: def.name, link, interface: canonicalInterface(l.target) })
    for (const w of interfaceWho(def)) if (!has(w.interface) || proposed[w.interface].fields[w.field] !== 'person') out.who.push(w)
  }
  for (const p of peeks) if (!has(p.interface)) out.peeks.push({ ...p, interface: canonicalInterface(p.interface) })
  sortBy(out.broken, x => `${x.type}\t${x.interface}`)
  sortBy(out.links, x => `${x.type}.${x.link}`)
  sortBy(out.who, x => `${x.type}.${x.action}.${x.link}.${x.field}`)
  sortBy(out.peeks, x => `${x.plugin}@${x.version}\t${x.interface}`)
  return out
}

/** The interface name a code site uses, or `*` when the name is passed in a variable. */
export const VARIABLE_INTERFACE = '*'

/**
 * One place in code that leans on an interface: the file and the nearest named function around it (once per
 * interface and place: no line number, no count). The inventory says, per place, what the code does there.
 */
export interface InterfaceCodeSite { interface: string; file: string; where: string }

/**
 * The inventory (`shared/core/interface-inventory.txt`): one fact per line, sorted, the interface's name
 * first — never a count or a total, so two PRs adding one fact each change two different lines (as the IPC
 * inventory). From `interfaces` (each one's promise), the core types (`types`) and the code's sites.
 *
 *   <interface>\tfield\t<field>\t<kind>          a promised field
 *   <interface>\toption\t<field>\t<option>       an option a promised choice must offer
 *   <interface>\tfinishes                        final states are promised
 *   <interface>\tclaimed-by\t<type>              a core type claims it
 *   <interface>\tlinked-by\t<type>.<link>        a core link targets it
 *   <interface>\twho\t<field>\t<type>.<action>   a core action's who-entry names its field
 *   <interface>\tcode\t<file>\t<function>        code branches on it there (`*`: a name passed in a variable)
 *
 * In the file each `code` line also says, after `\t# `, what that code does with the interface — written by
 * hand, kept by the regeneration, required by the test — so adding or changing a behaviour of an interface
 * is a change of the inventory, not a silent edit.
 */
export function interfaceInventoryLines(interfaces: Readonly<Record<string, InterfaceDef>>, types: Types, code: readonly InterfaceCodeSite[]): string[] {
  const lines = new Set<string>()
  for (const [name, i] of Object.entries(interfaces)) {
    for (const [field, kind] of Object.entries(i.fields)) lines.add(`${name}\tfield\t${field}\t${kind}`)
    for (const [field, options] of Object.entries(i.options ?? {})) for (const o of options) lines.add(`${name}\toption\t${field}\t${o}`)
    if (i.finishes) lines.add(`${name}\tfinishes`)
  }
  for (const [name, u] of Object.entries(interfaceUsage(types))) {
    for (const t of u.claimedBy) lines.add(`${name}\tclaimed-by\t${t}`)
    for (const l of u.links) lines.add(`${name}\tlinked-by\t${l.type}.${l.link}`)
    for (const w of u.who) lines.add(`${name}\twho\t${w.field}\t${w.type}.${w.action}`)
  }
  for (const c of code) lines.add(`${c.interface === VARIABLE_INTERFACE ? c.interface : canonicalInterface(c.interface)}\tcode\t${c.file}\t${c.where}`)
  return [...lines].sort()
}
