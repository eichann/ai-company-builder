/**
 * A company's extension of a plugin type against a newer plugin version
 * (plan C2, fit ladder ④, `.claude/rules/plugins.md` "Fitting a company").
 *
 * A company extends a business plugin's type with its own
 * `.acb/types/<name>.md` (a higher version, additive). When the company
 * chooses (or turns on) a plugin version whose type is newer, storing that
 * type over the company's would drop the company's fields. Instead the
 * conflicts are reported and nothing is stored over the company's
 * definition; the company (div's FDE) updates its extension first.
 *
 * A conflict is: the company's version is no longer higher than the plugin's
 * new one, or the company's definition lacks / changes the meaning of
 * something the plugin's new definition has (a field, link, state, action,
 * shared type, the storage or the parent it follows, `place_follows`; its rules) — the
 * same comparison the index applies to a
 * company's own type change (`compareTypeDefinitions`).
 */
import { canonicalTypeJson, compareTypeDefinitions, type TypeDefinition } from './record-types'

/** Sentences (Japanese, for the admin) naming each conflict; empty = the extension still holds. */
export function companyExtensionConflicts(company: TypeDefinition, incoming: TypeDefinition): string[] {
  const out: string[] = []
  const name = incoming.name
  if (incoming.version >= company.version) {
    out.push(`型「${name}」: 会社で広げた定義（版 ${company.version}）が、新しい版の型（版 ${incoming.version}）より新しくなくなります`)
  }
  // What the plugin's new definition has must still be in the company's, with the same meaning.
  for (const b of compareTypeDefinitions(incoming, company).breaking) {
    out.push(`型「${name}」: 会社で広げた定義が新しい版と合いません（新しい版に対して「${b}」ことになります）`)
  }
  // The company's definition is the one in force, and a company's file has no `rules`: the plugin's would be held nowhere.
  if (incoming.rules && canonicalTypeJson({ v: incoming.rules } as never) !== canonicalTypeJson({ v: company.rules ?? null } as never)) {
    out.push(`型「${name}」: 会社で広げた定義には、新しい版の決まり（rules）が入らないため、決まりが守られません`)
  }
  // The same for who may make one and what is only one (shared/core/type-create.ts).
  const same = (a: unknown, b: unknown) => canonicalTypeJson({ v: a ?? null } as never) === canonicalTypeJson({ v: b ?? null } as never)
  if ((incoming.createWho || incoming.unique) && (!same(incoming.createWho, company.createWho) || !same(incoming.unique, company.unique))) {
    out.push(`型「${name}」: 会社で広げた定義には、新しい版の「作れる人」「同じ物は1つだけ」（create_who・unique）が入らないため、守られません`)
  }
  if (incoming.waits && !same(incoming.waits, company.waits)) {
    out.push(`型「${name}」: 会社で広げた定義には、新しい版の待ち（waits）が入らないため、時間がたっても知らせられません`)
  }
  return out
}

/**
 * A plugin's types with the choices the company's extensions add (additive
 * only): what the company's mapping may name and what the AI is offered.
 * Everything else — kinds, `money`, actions, fields — stays the plugin's, so
 * an extension never changes which rules apply to a write.
 */
export function withCompanyChoices(types: Record<string, TypeDefinition>, extensions: ReadonlyMap<string, TypeDefinition>): Record<string, TypeDefinition> {
  return Object.fromEntries(Object.entries(types).map(([name, type]) => {
    const theirs = extensions.get(name)
    if (!theirs) return [name, type]
    const fields = Object.fromEntries(Object.entries(type.fields).map(([field, def]) => {
      const c = theirs.fields[field]
      if (def.kind !== 'choice' || c?.kind !== 'choice') return [field, def]
      const options = [...new Set([...(def.options ?? []), ...(c.options ?? [])])]
      return [field, { ...def, options, ...(def.optionLabels || c.optionLabels ? { optionLabels: { ...def.optionLabels, ...c.optionLabels } } : {}) }]
    }))
    return [name, { ...type, fields }]
  }))
}
