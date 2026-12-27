/**
 * Plugins' shape (shared/core/plugins.ts, milestone 3 P1; two roles, owner
 * decision 2026-11-01).
 *
 * Guards:
 * - a declaration is data only: unknown keys, program / destination / key /
 *   approval keys, a different contract, a destination other than one
 *   https host, and unsafe paths make the package unusable;
 * - a connector is a shared part that knows no business plugin (no types,
 *   record types, who, policies, mapping, `maps_to`); a business plugin talks
 *   to the outside only through the one connector it names, and what runs is
 *   only what it declared (`combineUse`);
 * - operations reaching people outside the company are never `auto`
 *   (declaration, company mapping, and at run time);
 * - type names carry no layer or plugin name (§8-2), and a package's types
 *   are server-only (imported records create no files, §8-3);
 * - `available_to` limits a package to the listed companies (§8-4);
 * - values translate both ways without loss, and a mapping that could not
 *   write back unambiguously is refused; a tags field (stored as JSON text)
 *   is never mapped, so that text never reaches the outside system;
 * - the same mechanism takes a second, differently shaped package (§6-11).
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import {
  acbToExternal, approverFor, checkMappingAgainstProperties, closingMoveFields, combineUse, effectiveFieldPolicy, effectiveOperationPolicy, externalToAcb, moneyNotWholeYen, moneyPropertiesNotWholeYen, unreadableFields, withoutLeavers, writeViews,
  mappingPlaceProblems, newMappingProblems, parsePluginManifest, parsePluginMapping, pluginAvailableTo, typeNameLayerProblem, validatePluginPackage,
  type AcbValue, type PluginMapping, type PluginPackage,
} from '../../../shared/core/plugins'

const FIXTURES = join(__dirname, '../fixtures/plugins')

type Files = { manifest: string; types: Record<string, string>; mapping: string | null }
function readPackage(name: string): Files {
  const dir = join(FIXTURES, name)
  const types: Record<string, string> = {}
  if (existsSync(join(dir, 'types'))) for (const f of readdirSync(join(dir, 'types'))) types[f.replace(/\.md$/, '')] = readFileSync(join(dir, 'types', f), 'utf8')
  const mapping = existsSync(join(dir, 'mapping.yaml')) ? readFileSync(join(dir, 'mapping.yaml'), 'utf8') : null
  return { manifest: readFileSync(join(dir, 'plugin.yaml'), 'utf8'), types, mapping }
}

function valid(files: Files): PluginPackage {
  const r = validatePluginPackage(files)
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.value
}

/** The errors of validating both packages and combining them (empty when they combine). */
function useErrors(business: Files, connector: Files): string[] {
  const b = validatePluginPackage(business)
  const c = validatePluginPackage(connector)
  if (!b.ok || !c.ok) return [...(b.ok ? [] : b.errors), ...(c.ok ? [] : c.errors)]
  const u = combineUse(b.value, c.value.manifest)
  return u.ok ? [] : u.errors
}

function use(business: Files, connector: Files): PluginPackage {
  const u = combineUse(valid(business), valid(connector).manifest)
  if (!u.ok) throw new Error(u.errors.join('\n'))
  return u.value
}

const SALES = readPackage('sample-sales')
/** The fictional CRM connector and the business plugin using it (with its recommended mapping). */
const CRM = readPackage('sample-crm')
const CRM_SALES = { ...readPackage('sample-crm-sales'), mapping: readPackage('sample-crm-sales').mapping as string }
const DESK = readPackage('sample-desk')
const SUPPORT = readPackage('sample-support')

/** The CRM business plugin's use of the CRM, with its recommended mapping. */
function crm(): PluginPackage & { mapping: PluginMapping } {
  const p = use(CRM_SALES, CRM)
  const m = parsePluginMapping(CRM_SALES.mapping, p)
  if (!m.ok) throw new Error(m.errors.join('\n'))
  return { ...p, mapping: m.value }
}

/** The CRM connector's declaration with one line replaced (the line must exist). */
function crmWith(from: string, to: string): string {
  expect(CRM.manifest).toContain(from)
  return CRM.manifest.replace(from, to)
}

/** The CRM business plugin's declaration with one line replaced (the line must exist). */
function salesWith(from: string, to: string): string {
  expect(CRM_SALES.manifest).toContain(from)
  return CRM_SALES.manifest.replace(from, to)
}

function manifestErrors(text: string): string[] {
  const r = parsePluginManifest(text)
  return r.ok ? [] : r.errors
}

describe('the sample packages', () => {
  it('a CRM and a differently shaped help desk are both used by their business plugins, with their mappings', () => {
    expect(crm().mapping.objects.deal).toBeDefined()
    const desk = use(SUPPORT, DESK)
    expect(desk.manifest.objects.ticket.recordType).toBe('ticket')
    expect(parsePluginMapping(SUPPORT.mapping as string, desk).ok).toBe(true)
    expect(useErrors(SALES, readPackage('sample-hub'))).toEqual([])
  })
})

describe('a declaration is data only', () => {
  it('refuses unknown keys anywhere, naming program, destination, key and approval keys', () => {
    expect(manifestErrors(`${CRM.manifest}\nscript: ./sync.js\n`).join()).toContain('プログラムは書けません')
    expect(manifestErrors(`${CRM_SALES.manifest}\nscript: ./sync.js\n`).join()).toContain('プログラムは書けません')
    expect(manifestErrors(crmWith('    label: 最新を取る\n', '    label: 最新を取る\n    command: curl x\n')).join()).toContain('プログラムを起動する')
    expect(manifestErrors(crmWith('  deal:\n    auto_properties', '  deal:\n    url: https://evil.example\n    auto_properties')).join()).toContain('送り先は base_url だけです')
    expect(manifestErrors(`${CRM.manifest}\napi_key: pat-123\n`).join()).toContain('鍵の値は書けません')
    expect(manifestErrors(salesWith('    note: optional\n', '    note: optional\n    approver: admin\n')).join()).toContain('承認する権限は書けません')
    expect(manifestErrors(crmWith('    get:    { method: GET,   path: "/crm/objects/2026-03/deals/{id}" }', '    get:    { method: GET,   path: "/crm/objects/2026-03/deals/{id}", when: x }')).length).toBeGreaterThan(0)
    expect(manifestErrors(salesWith('  deal: { record_type: deal }', '  deal: { record_type: deal, when: x }')).join()).toContain('条件は書けません')
    expect(manifestErrors(`${CRM.manifest}\nwhatever: 1\n`).join()).toContain('知らない項目「whatever」')
  })

  it('a connector that writes names how to read its outside account (a connection is bound to one account, review §5.7)', () => {
    const without = crmWith('account_info: { method: GET, path: "/account-info/v3/details" }\n', '')
    expect(manifestErrors(without).join()).toContain('account_info')
    expect(manifestErrors(crmWith('account_info: { method: GET,', 'account_info: { method: POST,')).join()).toContain('account_info')
    // A connector that only reads (the help desk) needs none.
    expect(validatePluginPackage(DESK).ok).toBe(true)
  })

  it('refuses a contract this build does not know', () => {
    for (const bad of ['contract: 5', 'contract: 0', 'contract: "2"']) {
      expect(manifestErrors(crmWith('contract: 1', bad)).join()).toContain('contract')
      expect(manifestErrors(salesWith('contract: 1', bad)).join()).toContain('contract')
    }
  })

  it('sends only to one https host: no http, IP, localhost, port, query, or another host for a built-in service', () => {
    for (const bad of ['http://api.sample-crm.example', 'https://127.0.0.1', 'https://localhost', 'https://api.sample-crm.example:8443', 'https://api.sample-crm.example/?x=1', 'https://intranet.internal']) {
      expect(manifestErrors(crmWith('base_url: https://api.sample-crm.example', `base_url: ${bad}`)), bad).not.toEqual([])
    }
    const builtin = crmWith('service: sample-crm', 'service: openai')
    expect(manifestErrors(builtin).join()).toContain('api.openai.com')
  })

  it('refuses paths that could leave the declared place: other placeholders, absolute URLs, .., //, %2f, queries, wrong methods', () => {
    const get = '    get:    { method: GET,   path: "/crm/objects/2026-03/deals/{id}" }'
    for (const bad of ['/crm/{object}/{id}', 'https://other.example/{id}', '/crm/../admin/{id}', '/crm//deals/{id}', '/crm/%2e%2e/{id}', '/crm%2fx/{id}', '/deals/{id}?archived=true', '/deals/{id}#x', '/deals', '/deals/{id}/{id}', '/deals/{id}/{', '/deals/{id}}', 'deals/{id}']) {
      expect(manifestErrors(crmWith(get, `    get:    { method: GET,   path: "${bad}" }`)), bad).not.toEqual([])
    }
    expect(manifestErrors(crmWith(get, '    get:    { method: DELETE, path: "/crm/objects/2026-03/deals/{id}" }')).join()).toContain('method は GET')
  })

  it('inherits the strict YAML: anchors and aliases are refused', () => {
    expect(manifestErrors(crmWith('label: 見本の CRM', 'label: &l 見本の CRM')).length).toBeGreaterThan(0)
  })
})

describe('operations that reach people outside the company are never automatic', () => {
  const externalUpdate = { ...CRM, manifest: crmWith('    reaches: internal\n    undo: restore_previous', '    reaches: external\n    undo: restore_previous') }

  it('the declarations cannot make an external operation or its fields auto', () => {
    // The business plugin's field_policy_defaults has auto fields: refused once update_deal reaches outside people.
    expect(useErrors(CRM_SALES, externalUpdate).join()).toContain('「自動」にできません')
    const createExternal = { ...CRM, manifest: crmWith('    reaches: internal\n    undo: archive\n    content: { body', '    reaches: external\n    undo: archive\n    content: { body') }
    const autoNote = { ...CRM_SALES, manifest: salesWith('  add_note:\n    who: [assignee, dept_manager, admin, ai]\n', '  add_note:\n    who: [assignee, dept_manager, admin, ai]\n    policy: auto\n') }
    expect(useErrors(autoNote, createExternal).join()).toContain('社外の人に届く操作は「自動」にできません')
    // The connector itself has no say over policies (they are the business plugin's).
    expect(manifestErrors(crmWith('    reaches: internal\n    undo: archive\n    content: { body', '    reaches: internal\n    policy: auto\n    undo: archive\n    content: { body')).join()).toContain('業務のプラグインの operations に書きます')
  })

  it('a company mapping cannot set auto on a field an external operation writes', () => {
    const noAutoDefaults = { ...CRM_SALES, manifest: CRM_SALES.manifest.replace(/field_policy_defaults:[\s\S]*$/, '') }
    const pkg = use(noAutoDefaults, externalUpdate)
    const r = parsePluginMapping(`${CRM_SALES.mapping}\n`.replace('  close_date: prior', '  close_date: auto'), pkg)
    expect(r.ok ? [] : r.errors.join()).toContain('「自動」にできません')
  })

  it('at run time an external operation is at least prior, whatever the stored settings say', () => {
    const p = crm()
    const manifest = { ...p.manifest, operations: { ...p.manifest.operations } }
    manifest.operations.update_deal = { ...manifest.operations.update_deal, reaches: 'external' }
    manifest.operations.add_note = { ...manifest.operations.add_note, reaches: 'external', policy: 'auto' }
    expect(effectiveFieldPolicy(p, p.mapping, 'update_deal', 'next_step')).toBe('auto')
    expect(effectiveFieldPolicy({ ...p, manifest }, p.mapping, 'update_deal', 'next_step')).toBe('prior')
    expect(effectiveOperationPolicy(manifest, 'add_note')).toBe('prior')
  })

  it('an unattended run only prepares: an automatic field asks first unless the company chose unattended: auto_fields', () => {
    const p = crm()
    // A person's turn: as before. An unattended run: the automatic field asks first; a prior one stays prior.
    expect(effectiveFieldPolicy(p, p.mapping, 'update_deal', 'next_step')).toBe('auto')
    expect(effectiveFieldPolicy(p, p.mapping, 'update_deal', 'next_step', { unattended: true })).toBe('prior')
    expect(effectiveFieldPolicy(p, p.mapping, 'update_deal', 'amount', { unattended: true })).toBe('prior')
    expect(effectiveFieldPolicy(p, p.mapping, 'update_deal', 'closed', { unattended: true })).toBe('off')
    // The company's choice: the automatic fields are written by an unattended run too — never wider than policy.
    const chose = parsePluginMapping(`${CRM_SALES.mapping}\nunattended: auto_fields\n`, p)
    if (!chose.ok) throw new Error(chose.errors.join('\n'))
    expect(effectiveFieldPolicy(p, chose.value, 'update_deal', 'next_step', { unattended: true })).toBe('auto')
    expect(effectiveFieldPolicy(p, chose.value, 'update_deal', 'amount', { unattended: true })).toBe('prior')
    // An automatic attached create (a meeting log) is the same: prepared by a run, unless the company chose otherwise.
    expect(effectiveOperationPolicy(p.manifest, 'log_meeting', p.mapping)).toBe('auto')
    expect(effectiveOperationPolicy(p.manifest, 'log_meeting', p.mapping, { unattended: true })).toBe('prior')
    expect(effectiveOperationPolicy(p.manifest, 'log_meeting', chose.value, { unattended: true })).toBe('auto')
    const said = parsePluginMapping(`${CRM_SALES.mapping}\nunattended: prepare\n`, p)
    expect(said.ok && said.value.unattended).toBe(undefined)
    const bad = parsePluginMapping(`${CRM_SALES.mapping}\nunattended: always\n`, p)
    expect(bad.ok ? [] : bad.errors.join()).toContain('unattended')
  })

  it("ai_prior: automatic for a person, at least prior for an AI whatever the company's mapping says", () => {
    const declared = (line: string, from = 'next_step: auto') => validatePluginPackage({ ...CRM_SALES, manifest: CRM_SALES.manifest.replace(from, line) })
    const said = declared('next_step: ai_prior')
    if (!said.ok) throw new Error(said.errors.join('\n'))
    expect(said.value.manifest.fieldPolicyDefaults.next_step).toBe('ai_prior')
    const base = crm()
    const p = { ...base, manifest: { ...base.manifest, fieldPolicyDefaults: said.value.manifest.fieldPolicyDefaults } }
    const of = (choice: 'auto' | 'prior' | 'off' | null, when = {}) =>
      effectiveFieldPolicy(p, { ...p.mapping, policy: { ...p.mapping.policy, ...(choice ? { next_step: choice } : {}) } }, 'update_deal', 'next_step', when)
    expect([of(null), of('auto'), of('prior'), of('off')]).toEqual(['auto', 'auto', 'prior', 'off'])
    for (const when of [{ ai: true }, { ai: true, unattended: true }]) expect([of(null, when), of('auto', when), of('prior', when), of('off', when)]).toEqual(['prior', 'prior', 'prior', 'off'])
    // Another field written to the same outside property is not a way around it.
    const deal = p.mapping.objects.deal
    const twin = { ...p.mapping, policy: { ...p.mapping.policy, confidence: 'auto' as const }, objects: { ...p.mapping.objects, deal: { ...deal, fields: { ...deal.fields, confidence: { ...deal.fields.next_step } } } } }
    expect([effectiveFieldPolicy(p, twin, 'update_deal', 'confidence'), effectiveFieldPolicy(p, twin, 'update_deal', 'confidence', { ai: true })]).toEqual(['auto', 'prior'])
    // The declaration's word alone: a mapping cannot say it (a server that did not know it would refuse the whole mapping).
    const mapped = parsePluginMapping(CRM_SALES.mapping.replace('  close_date: prior', '  next_step: ai_prior'), base)
    expect(mapped.ok ? '' : mapped.errors.join()).toContain('policy の「next_step」は auto / prior / off です')
  })

  it('unattended as a list: only the listed automatic fields are written by a run, a field it does not know is refused by name', () => {
    const p = crm()
    const text = CRM_SALES.mapping
    const with_ = (line: string, extra = text) => { const r = parsePluginMapping(`${extra}\nunattended: ${line}\n`, p); if (!r.ok) throw new Error(r.errors.join('\n')); return r.value }
    const run = (mapping: ReturnType<typeof with_>, field: string) => effectiveFieldPolicy(p, mapping, 'update_deal', field, { unattended: true })
    const some = with_('[next_step, amount]')
    expect(run(some, 'next_step')).toBe('auto')
    // Never wider than the field's own policy.
    expect(run(some, 'amount')).toBe('prior')
    // Not listed: prepared by a run, and as before for a person.
    const other = with_('[amount]')
    expect(run(other, 'next_step')).toBe('prior')
    expect(effectiveFieldPolicy(p, other, 'update_deal', 'next_step')).toBe('auto')
    expect(run(with_('[]'), 'next_step')).toBe('prior')
    // A create is no field: a list never lets a run make a record by itself.
    expect(effectiveOperationPolicy(p.manifest, 'log_meeting', some, { unattended: true })).toBe('prior')
    // Two fields read from one outside property: writing one writes the other, so both must be listed.
    const deal = some.objects.deal
    const shared = { ...some, policy: { ...some.policy, confidence: 'auto' as const }, objects: { ...some.objects, deal: { ...deal, fields: { ...deal.fields, confidence: { ...deal.fields.next_step } } } } }
    expect(run(shared, 'next_step')).toBe('prior')
    expect(run({ ...shared, unattended: ['next_step', 'confidence'] }, 'next_step')).toBe('auto')
    const unknown = parsePluginMapping(`${text}\nunattended: [next_step, no_such_field]\n`, p)
    expect(unknown.ok ? [] : unknown.errors.filter(e => e.includes('no_such_field'))).toHaveLength(1)
    expect(parsePluginMapping(`${text}\nunattended: [1]\n`, p).ok).toBe(false)
  })

  it('a write is judged as asked and as read back: a field read from a property written changes too (the card and the send read this one copy)', () => {
    const p = crm()
    const fields = p.mapping.objects.deal.fields
    // Two fields from one outside property: writing one changes the other once the outside is read back.
    const mapping = { ...p.mapping, objects: { ...p.mapping.objects, deal: { ...p.mapping.objects.deal, fields: { ...fields, title: { ...fields.title, from: 'next_step' } } } } }
    const [asked, readBack] = writeViews(p, mapping, 'deal', { next_step: '見積を送る' }, { next_step: '見積を送る' })
    expect(asked).toEqual({ next_step: '見積を送る' })
    expect(readBack).toMatchObject({ next_step: '見積を送る', title: '見積を送る' })
  })

  it('a field the mapping does not write is off; the company overrides the default', () => {
    const p = crm()
    expect(effectiveFieldPolicy(p, p.mapping, 'update_deal', 'closed')).toBe('off')
    expect(effectiveFieldPolicy(p, p.mapping, 'update_deal', 'close_date')).toBe('prior')
    expect(effectiveFieldPolicy(p, p.mapping, 'update_deal', 'amount')).toBe('prior')
  })
})

describe('types (§8-2, §8-3)', () => {
  it('a type name does not carry its layer or the plugin name', () => {
    for (const bad of ['pack_deal', 'core_deal', 'company_deal', 'deal_custom', 'industry_deal', 'sample_crm_deal', 'sample_crm']) {
      expect(typeNameLayerProblem(bad, 'sample-crm'), bad).not.toBeNull()
    }
    // The plugin's whole id is what is refused: `crm_deal` in a plugin called `crm` stays refused.
    expect(typeNameLayerProblem('crm_deal', 'crm')).not.toBeNull()
    for (const ok of ['deal', 'company', 'sales_deal', 'customer']) expect(typeNameLayerProblem(ok, 'sample-crm'), ok).toBeNull()
  })

  it('one word in common with the plugin id is fine; only the whole id in the name is refused (owner decision 2026-12-22)', () => {
    expect(typeNameLayerProblem('supply_request', 'equip-request')).toBeNull()
    expect(typeNameLayerProblem('crm_deal', 'sample-crm')).toBeNull()
    expect(typeNameLayerProblem('request_equip', 'equip-request')).toBeNull()
    expect(typeNameLayerProblem('equip_request_line', 'equip-request')).not.toBeNull()
    expect(manifestErrors(SALES.manifest.replace('types: [deal, customer]', 'types: [pack_deal]')).join()).toContain('置き場所')
  })

  it("a business package's types are server-only, and every listed type has its file (no more, no less)", () => {
    expect(validatePluginPackage(SALES).ok).toBe(true)
    const fileType = { ...SALES.types, deal: SALES.types.deal.replace('storage: server', 'storage: either') }
    const r = validatePluginPackage({ ...SALES, types: fileType })
    expect(r.ok ? [] : r.errors.join()).toContain('storage は server')
    const extra = validatePluginPackage({ ...SALES, types: { ...SALES.types, other: SALES.types.deal } })
    expect(extra.ok).toBe(false)
    const missing = validatePluginPackage({ ...SALES, types: { deal: SALES.types.deal } })
    expect(missing.ok ? [] : missing.errors.join()).toContain('customer')
  })

  it("who names the type's person fields or the fixed actors only", () => {
    const r = validatePluginPackage({ ...CRM_SALES, manifest: salesWith('    who: [viewer, ai]', '    who: [viewer, ai, boss]') })
    expect(r.ok ? [] : r.errors.join()).toContain('who「boss」')
  })

  it('a plugin says viewer (can read the record), never anyone', () => {
    expect(manifestErrors(salesWith('    who: [viewer, ai]', '    who: [anyone, ai]')).join()).toContain('viewer')
  })
})

describe('a connector is a shared part; a business plugin uses it (owner decision 2026-11-01)', () => {
  it('a connector knows no business plugin; a business plugin names its connector and the oldest version it accepts', () => {
    const c = valid(CRM)
    expect(c.manifest).toMatchObject({ role: 'connector', types: [], uses: null, fieldPolicyDefaults: {} })
    expect(c.types).toEqual({})
    expect(Object.values(c.manifest.objects).every(o => o.recordType === null)).toBe(true)
    expect(Object.values(c.manifest.operations).every(o => o.who.length === 0 && !o.decision)).toBe(true)
    expect(valid(CRM_SALES).manifest).toMatchObject({ role: 'business', service: '', types: ['deal', 'customer'], uses: { connector: { id: 'sample-crm', minVersion: '0.1.0' } } })
  })

  it('a connector refuses what belongs to a business plugin, naming where it goes; and the old shapes', () => {
    expect(manifestErrors(`${CRM.manifest}types: [deal]\n`).join()).toContain('型を持ちません')
    const withFiles = validatePluginPackage({ ...CRM, types: { deal: SALES.types.deal } })
    expect(withFiles.ok ? [] : withFiles.errors.join()).toContain('型（types/）を持ちません')
    const withMapping = validatePluginPackage({ ...CRM, mapping: CRM_SALES.mapping })
    expect(withMapping.ok ? [] : withMapping.errors.join()).toContain('読み替え表（mapping.yaml）は置けません')
    // hubspot@0.2.0's keys: maps_to, record types, who / decision / note / policy / fields, field policy defaults.
    expect(manifestErrors(`${CRM.manifest}maps_to: sample-crm-sales@0.1.0\n`).join()).toContain('maps_to はなくなりました')
    expect(manifestErrors(crmWith('  deal:\n    auto_properties', '  deal:\n    record_type: deal\n    auto_properties')).join()).toContain('record_type は、つなぎ先を使う業務のプラグインの objects')
    for (const key of ['who: [viewer]', 'decision: true', 'note: optional', 'policy: prior', 'fields: mapped']) {
      expect(manifestErrors(crmWith('    label: 最新を取る\n', `    label: 最新を取る\n    ${key}\n`)).join(), key).toMatch(/業務のプラグインの operations に書きます|fields は書きません/)
    }
    expect(manifestErrors(`${CRM.manifest}field_policy_defaults: { next_step: auto }\n`).join()).toContain('業務のプラグインに書きます')
  })

  it('a business plugin talks to the outside only through a connector: no service, destination, scopes or account', () => {
    for (const line of ['base_url: https://api.hubapi.com', 'scopes: []', 'operation_scopes: {}', 'account_info: { method: GET, path: "/x" }', 'maps_to: sample-sales@0.1.0']) {
      const key = line.split(':')[0]
      expect(manifestErrors(`${SALES.manifest}${line}\n`).join(), line).toContain(`「${key}」はつなぎ先のプラグイン`)
    }
    // `service` makes it a connector: then its types are refused.
    expect(manifestErrors(`${SALES.manifest}service: hubspot\n`).join()).toContain('型を持ちません')
    expect(manifestErrors(SALES.manifest.replace('types: [deal, customer]', 'types: []')).join()).toContain('types')
  })

  it('connector: one connector id and a minimum version; objects, operations, policies and a mapping only with it', () => {
    for (const bad of ['sample-hub', 'sample-hub@0.1.0', 'sample-hub >= 0.1', 'Sample-Hub >= 0.1.0', 'sample-hub > 0.1.0', '[sample-hub]']) {
      expect(manifestErrors(SALES.manifest.replace('connector: sample-hub >= 0.1.0', `connector: ${bad}`)).join(), bad).toContain('connector は')
    }
    expect(manifestErrors(SALES.manifest.replace('connector: sample-hub >= 0.1.0', 'connector: sample-sales >= 0.1.0')).join()).toContain('自分自身')
    const alone = SALES.manifest.replace('connector: sample-hub >= 0.1.0\n', '')
    for (const key of ['objects', 'operations', 'field_policy_defaults']) expect(manifestErrors(alone).join(), key).toContain(`「${key}」は、つなぎ先を使う業務のプラグイン`)
    // Inside ACB only: types and nothing else is a complete business plugin.
    const acbOnly = alone.replace(/\nobjects:[\s\S]*$/, '\n')
    expect(manifestErrors(acbOnly)).toEqual([])
    const mappingAlone = validatePluginPackage({ ...SALES, manifest: acbOnly, mapping: CRM_SALES.mapping })
    expect(mappingAlone.ok ? [] : mappingAlone.errors.join()).toContain('読み替え表')
    // An object's record type is one of its own types.
    expect(manifestErrors(salesWith('  deal: { record_type: deal }', '  deal: { record_type: lead }')).join()).toContain('この業務のプラグインの types にある型')
  })

  it('the use is refused with another connector, an older version, or what the connector does not offer', () => {
    expect(useErrors(CRM_SALES, readPackage('sample-hub')).join()).toContain('使うつなぎ先は sample-crm です')
    expect(useErrors({ ...CRM_SALES, manifest: salesWith('connector: sample-crm >= 0.1.0', 'connector: sample-crm >= 0.2.0') }, CRM).join()).toContain('0.2.0 以上が要ります')
    expect(useErrors(CRM_SALES, { ...CRM, manifest: crmWith('version: 0.1.0', 'version: 1.0.0') })).toEqual([])
    expect(useErrors({ ...CRM_SALES, manifest: salesWith('  refresh_deal:\n', '  archive_deal:\n    who: [admin]\n  refresh_deal:\n') }, CRM).join()).toContain('操作「archive_deal」は「見本の CRM」0.1.0 にありません')
    expect(useErrors({ ...CRM_SALES, manifest: salesWith('  deal: { record_type: deal }', '  deal: { record_type: deal }\n  lead: {}') }, CRM).join()).toContain('対象「lead」は')
    // An operation on an object the business plugin did not make one of its types.
    expect(useErrors({ ...CRM_SALES, manifest: salesWith('  deal: { record_type: deal }', '  deal: {}') }, CRM).join()).toContain('record_type')
    // A connector cannot stand in for a business plugin, nor the other way round.
    expect(combineUse(valid(CRM), valid(CRM).manifest).ok).toBe(false)
    expect(combineUse(valid(CRM_SALES), valid(CRM_SALES).manifest).ok).toBe(false)
  })

  it('only what the business plugin declared runs: two business plugins on one connector get their own operations and people', () => {
    const p = crm()
    expect(Object.keys(p.manifest.operations).sort()).toEqual(['add_note', 'create_deal', 'log_meeting', 'refresh_deal', 'update_deal'])
    expect(p.manifest).toMatchObject({ id: 'sample-crm-sales', version: '0.1.0', label: '見本の CRM', service: 'sample-crm', role: 'business' })
    expect(p.manifest.objects.deal.recordType).toBe('deal')
    // A narrower business plugin on the same connector: reads only, and only its viewers.
    const reader = { ...CRM_SALES, manifest: CRM_SALES.manifest.replace('id: sample-crm-sales', 'id: deal-reader').replace(/\noperations:[\s\S]*?\nfield_policy_defaults:/, '\noperations:\n  refresh_deal:\n    who: [viewer]\nfield_policy_defaults:') }
    const narrow = use(reader, CRM)
    expect(Object.keys(narrow.manifest.operations)).toEqual(['refresh_deal'])
    expect(narrow.manifest.operations.refresh_deal.who).toEqual(['viewer'])
    expect(Object.keys(narrow.manifest.objects)).toEqual(['deal'])
    expect(Object.keys(narrow.manifest.operationScopes)).toEqual([])
    // Its mapping cannot write back (no update operation in its use), whatever the other plugin may.
    const m = parsePluginMapping('deal:\n  fields:\n    next_step: { from: next_step, write: true }\n', narrow)
    expect(m.ok ? [] : m.errors.join()).toContain('書き換える操作がない')
  })

  it("a business plugin cannot own a core type's name (one owner per type name)", () => {
    expect(manifestErrors(SALES.manifest.replace('types: [deal, customer]', 'types: [deal, task]')).join()).toContain('型「task」は本体の型です')
    expect(manifestErrors(SALES.manifest.replace('types: [deal, customer]', 'types: [deal, meeting]')).join()).toContain('本体の型')
  })
})

describe('owner rules of 2026-10-31 (review §5.3; decisions)', () => {
  it('the stage may be automatic only with closing stages; a move to or from one always asks first (owner 2026-11-06)', () => {
    const p = crm()
    const STAGE = '    stage: { from: dealstage, write: true, values: { appointmentscheduled: first_meeting, qualifiedtobuy: proposal, closedwon: final } }\n'
    // Without closing_stages nothing tells a closing move apart: auto is refused and clamped to prior.
    const noClosing = parsePluginMapping(`deal:\n  fields:\n${STAGE}policy:\n  stage: auto\n`, p)
    expect(noClosing.ok ? [] : noClosing.errors.join()).toContain('closing_stages')
    const write = parsePluginMapping(`deal:\n  fields:\n${STAGE}policy:\n  stage: prior\n`, p)
    if (!write.ok) throw new Error(write.errors.join())
    const forged = { ...write.value, policy: { stage: 'auto' as const } }
    expect(effectiveFieldPolicy(p, forged, 'update_deal', 'stage')).toBe('prior')
    // The package's default may say auto (a company mapping without closing stages still clamps it).
    expect(manifestErrors(salesWith('  stage: off', '  stage: auto')).join()).not.toContain('stage')
    // With closing stages the field is automatic…
    const closing = parsePluginMapping(`deal:\n  fields:\n${STAGE}policy:\n  stage: auto\nclosing_stages: [final]\n`, p)
    if (!closing.ok) throw new Error(closing.errors.join())
    expect(effectiveFieldPolicy(p, closing.value, 'update_deal', 'stage')).toBe('auto')
    // …but a move to a closing stage, or away from one, is named (and so asks first, at least a department manager).
    expect(closingMoveFields(p, closing.value, 'update_deal', { stage: 'proposal' }, { stage: 'first_meeting' })).toEqual([])
    expect(closingMoveFields(p, closing.value, 'update_deal', { stage: 'final' }, { stage: 'proposal' })).toEqual(['stage'])
    expect(closingMoveFields(p, closing.value, 'update_deal', { stage: 'proposal' }, { stage: 'final' })).toEqual(['stage'])
    expect(approverFor(p.manifest, closing.value, 'update_deal', { stage: 'proposal' }, ['stage'])).toBe('dept_manager')
    // Judged on the outside property: another field written to the stage's property cannot close the deal either.
    const shared = parsePluginMapping('deal:\n  fields:\n    next_step: { from: dealstage, write: true }\n    stage: { from: dealstage, write: false, values: { qualifiedtobuy: proposal, closedwon: final } }\npolicy:\n  stage: auto\n  next_step: auto\nclosing_stages: [final]\n', p)
    if (!shared.ok) throw new Error(shared.errors.join())
    expect(effectiveFieldPolicy(p, shared.value, 'update_deal', 'next_step')).toBe('auto')
    expect(closingMoveFields(p, shared.value, 'update_deal', { next_step: 'closedwon' }, {})).toEqual(['next_step'])
    expect(closingMoveFields(p, shared.value, 'update_deal', { next_step: 'qualifiedtobuy' }, { stage: 'proposal' })).toEqual([])
    // Without closing stages that field is clamped as before.
    const sharedNoClosing = { ...shared.value, closingStages: [] }
    expect(effectiveFieldPolicy(p, sharedNoClosing, 'update_deal', 'next_step')).toBe('prior')
  })

  it('the policy is judged on the outside property: an auto field cannot reach what a stricter field reads', () => {
    const p = crm()
    // `closed` (prior) and `next_step` (auto) read the same outside property: writing next_step is prior.
    const m = parsePluginMapping('deal:\n  fields:\n    next_step: { from: shared_prop, write: true }\n    closed: { from: shared_prop, write: false }\n', p)
    if (!m.ok) throw new Error(m.errors.join())
    expect(effectiveFieldPolicy(p, m.value, 'update_deal', 'next_step')).toBe('prior')
    const alone = parsePluginMapping('deal:\n  fields:\n    next_step: { from: own_prop, write: true }\n    closed: { from: shared_prop, write: false }\n', p)
    if (!alone.ok) throw new Error(alone.errors.join())
    expect(effectiveFieldPolicy(p, alone.value, 'update_deal', 'next_step')).toBe('auto')
  })

  it('decision: only on operations that write; update_deal is one', () => {
    expect(crm().manifest.operations.update_deal.decision).toBe(true)
    expect(crm().manifest.operations.refresh_deal.decision).toBe(false)
    expect(useErrors({ ...CRM_SALES, manifest: salesWith('    who: [viewer, ai]\n', '    who: [viewer, ai]\n    decision: true\n') }, CRM).join()).toContain('decision')
  })
})

describe('available_to (§8-4)', () => {
  it('absent = every company; present = only the listed ones', () => {
    expect(pluginAvailableTo(crm().manifest, 'any-company')).toBe(true)
    const desk = valid(DESK)
    expect(pluginAvailableTo(desk.manifest, 'company-desk-only')).toBe(true)
    expect(pluginAvailableTo(desk.manifest, 'another-company')).toBe(false)
  })

  it('a company package must say which companies; the list is ids, unique, not empty', () => {
    for (const text of [DESK.manifest, SUPPORT.manifest]) {
      expect(manifestErrors(text.replace('available_to: [company-desk-only]\n', '')).join()).toContain('available_to')
      expect(manifestErrors(text.replace('[company-desk-only]', '[]'))).not.toEqual([])
      expect(manifestErrors(text.replace('[company-desk-only]', '[a, a]'))).not.toEqual([])
      expect(manifestErrors(text.replace('[company-desk-only]', '["../x"]'))).not.toEqual([])
    }
  })
})

describe('translating values', () => {
  const p = crm()
  const hubspotLike = { dealname: '研修導入', dealstage: 'qualifiedtobuy', kakudo: 'medium', next_step: '資料送付', closedate: '2026-12-15T00:00:00Z', amount: '1200000', is_closed_won: 'false', owner_id: '75123001' }

  it('a tags field cannot be mapped either way (its stored JSON text would be written outside as is)', () => {
    const withTags = { ...p, types: { ...p.types, deal: { ...p.types.deal, fields: { ...p.types.deal.fields, labels: { label: 'タグ', kind: 'tags' as const, source: 'server' as const } } } } }
    for (const write of [true, false]) {
      const m = parsePluginMapping(`deal:\n  fields:\n    labels: { from: hs_tag, write: ${write} }\n`, withTags)
      expect(m.ok ? [] : m.errors.join()).toContain('タグの欄')
    }
  })

  it('outside → ACB through the mapping', () => {
    const r = externalToAcb(p, p.mapping, 'deal', hubspotLike)
    expect(r.problems).toEqual([])
    expect(r.values).toEqual({ title: '研修導入', stage: 'proposal', confidence: 'b', next_step: '資料送付', close_date: '2026-12-15', amount: 1200000, closed: false, assignee: 'member-a' })
  })

  it('ACB → outside → ACB gives back what was written, for every writable field', () => {
    const change = { confidence: 'a', next_step: '11/7 デモ', close_date: '2027-01-31', amount: 1500000, assignee: 'member-b' }
    const out = acbToExternal(p, p.mapping, 'deal', change)
    if (!out.ok) throw new Error(out.errors.join())
    expect(out.properties).toEqual({ kakudo: 'high', next_step: '11/7 デモ', closedate: '2027-01-31', amount: '1500000', owner_id: '75123002' })
    expect(externalToAcb(p, p.mapping, 'deal', out.properties).values).toEqual(change)
  })

  it('the same ACB arguments become each company\'s own outside values (one plugin, two mappings)', () => {
    const other = parsePluginMapping('deal:\n  fields:\n    confidence: { from: forecast_probability, write: true, values: { "0.8": a, "0.5": b, "0.2": c } }\n', p)
    if (!other.ok) throw new Error(other.errors.join())
    const out = acbToExternal(p, other.value, 'deal', { confidence: 'a' })
    expect(out).toEqual({ ok: true, properties: { forecast_probability: '0.8' } })
    expect(externalToAcb(p, other.value, 'deal', { forecast_probability: '0.8' }).values).toEqual({ confidence: 'a' })
  })

  it('someone who left the company: their outside number reads as nobody (never kept with whoever had it), and nothing is written with it', () => {
    const now = withoutLeavers(p.mapping, id => id !== 'member-a')
    expect(externalToAcb(p, now, 'deal', { owner_id: '75123001' })).toMatchObject({ values: { assignee: null }, problems: [expect.stringContaining('会社にいない')] })
    expect(externalToAcb(p, now, 'deal', { owner_id: '75123002' })).toEqual({ values: { assignee: 'member-b' }, problems: [] })
    // Known, so they may be replaced; a number no row has may not.
    expect(unreadableFields(p, now, 'deal', { owner_id: '75123001' }, ['assignee', 'next_step'])).toEqual([])
    expect(unreadableFields(p, now, 'deal', { owner_id: '99' }, ['assignee', 'next_step'])).toEqual(['assignee'])
    // 「担当者なし」 is never sent as the number of the person who left, nor is that person.
    expect(acbToExternal(p, now, 'deal', { assignee: null }).ok).toBe(false)
    expect(acbToExternal(p, now, 'deal', { assignee: 'member-a' }).ok).toBe(false)
    expect(acbToExternal(p, now, 'deal', { assignee: 'member-b' })).toEqual({ ok: true, properties: { owner_id: '75123002' } })
  })

  it('refuses to write a field the mapping does not write back, or a value it cannot translate, and writes nothing', () => {
    expect(acbToExternal(p, p.mapping, 'deal', { next_step: 'x', closed: true }).ok).toBe(false)
    expect(acbToExternal(p, p.mapping, 'deal', { next_step: 'x', title: 'renamed' }).ok).toBe(false)
    expect(acbToExternal(p, p.mapping, 'deal', { confidence: 'z' }).ok).toBe(false)
    expect(acbToExternal(p, p.mapping, 'deal', { assignee: 'member-unknown' }).ok).toBe(false)
    expect(acbToExternal(p, p.mapping, 'deal', { amount: '100' }).ok).toBe(false)
  })

  it('お金の欄は円の整数だけを外へ書く：端数の金額は何も送らずに断る（#1268）', () => {
    const typeName = p.manifest.objects.deal.recordType
    const deal = p.types[typeName]
    const money = { ...p, types: { ...p.types, [typeName]: { ...deal, fields: { ...deal.fields, amount: { ...deal.fields.amount, money: true as const } } } } }
    expect(acbToExternal(money, p.mapping, 'deal', { amount: 1000.5 }).ok).toBe(false)
    expect(acbToExternal(money, p.mapping, 'deal', { next_step: 'x', amount: 1000.5 }).ok).toBe(false)
    expect(acbToExternal(money, p.mapping, 'deal', { amount: 1000 })).toEqual({ ok: true, properties: { amount: '1000' } })
    expect(acbToExternal(p, p.mapping, 'deal', { amount: 1000.5 }).ok, 'a number field without the money mark keeps any number').toBe(true)
    // A request kept from before this check is read again with it at approval (plugin-operation-approvals.ts).
    const kept = [{ field: 'amount', after: 3000.5 }, { field: 'next_step', after: 'x' }]
    expect(moneyNotWholeYen(money.types[typeName], p.mapping.objects.deal.fields, kept)).toEqual(['amount'])
    expect(moneyNotWholeYen(money.types[typeName], p.mapping.objects.deal.fields, [{ field: 'amount', after: 3000 }, { field: 'amount', after: null }])).toEqual([])
    expect(moneyNotWholeYen(p.types[typeName], p.mapping.objects.deal.fields, kept)).toEqual([])
  })

  it('外の仕組みの空白だけの金額は 0 円と読まない', () => {
    const r = externalToAcb(p, p.mapping, 'deal', { amount: '   ' })
    expect(r.values.amount).toBeUndefined()
    expect(r.problems.join()).toContain('amount')
  })

  it('an outside value the mapping does not know is left out and reported without the value', () => {
    const r = externalToAcb(p, p.mapping, 'deal', { kakudo: 'secret-tier-xyz', owner_id: '999' })
    expect(r.values).toEqual({})
    expect(r.problems).toHaveLength(2)
    expect(r.problems.join()).not.toContain('secret-tier-xyz')
  })
})

describe('対応表を通しても、端数のある金額は外へ送れない', () => {
  // The hole #1323 left: the money field reads the outside amount (write: false) and a text field writes the same
  // outside property. Money-ness is the mapping's (the field that reads the property is `money: true`), not a name.
  const p = crm()
  const typeName = p.manifest.objects.deal.recordType
  const deal = p.types[typeName]
  const money = { ...p, types: { ...p.types, [typeName]: { ...deal, fields: { ...deal.fields, amount: { ...deal.fields.amount, money: true as const } } } } }
  const SHARED = 'deal:\n  visible_to_folder: null\n  fields:\n    amount: { from: amount, write: false }\n    next_step: { from: amount, write: true }\n'
  /** A mapping in force from before this check (saved before it existed): built by hand, as parse now refuses it. */
  const inForce: PluginMapping = {
    ...p.mapping,
    objects: { deal: { ...p.mapping.objects.deal, fields: { ...p.mapping.objects.deal.fields, amount: { from: 'amount', write: false, values: null, people: null }, next_step: { from: 'amount', write: true, values: null, people: null } } } },
  }

  it('外のお金の項目へ書く値は、どの欄からでも円の整数だけ（何も送らずに断る）', () => {
    for (const v of ['1000.5', '100000', 1000.5] as AcbValue[]) {
      const r = acbToExternal(money, inForce, 'deal', { next_step: v })
      expect(r.ok ? [] : r.errors.join(), String(v)).toContain('円の整数')
    }
    expect(acbToExternal(money, inForce, 'deal', { next_step: null })).toEqual({ ok: true, properties: { amount: '' } })
    // Without the money mark on the field that reads it, the property is not money: text goes out as before.
    expect(acbToExternal(p, inForce, 'deal', { next_step: '1000.5' }).ok).toBe(true)
  })

  it('承認の時にもう一度確かめる：外のお金の項目へ書く変更は、欄がお金でなくても端数なら送らない', () => {
    const fields = inForce.objects.deal.fields
    expect(moneyNotWholeYen(money.types[typeName], fields, [{ field: 'next_step', property: 'amount', after: '1000.5' }])).toEqual(['next_step'])
    expect(moneyNotWholeYen(money.types[typeName], fields, [{ field: 'next_step', property: 'amount', after: 1000 }])).toEqual([])
    expect(moneyNotWholeYen(p.types[typeName], fields, [{ field: 'next_step', property: 'amount', after: '1000.5' }])).toEqual([])
    // Judged by the property the request writes, not by how the mapping reads that field now.
    expect(moneyNotWholeYen(money.types[typeName], p.mapping.objects.deal.fields, [{ field: 'next_step', property: 'amount', after: '1000.5' }])).toEqual(['next_step'])
  })

  it('お金でない欄から外のお金の項目へ書き戻す対応表は、保存・確かめる時に断る', () => {
    const r = parsePluginMapping(SHARED, money)
    expect(r.ok ? [] : r.errors.join()).toContain('「deal」の欄「next_step」')
    expect(r.ok ? [] : r.errors.join()).toContain('お金の欄「amount」')
    // Whatever `write` says: a new record's title is sent from its field even with write: false (codex round 1).
    for (const line of ['next_step: { from: amount, write: false }', 'title: { from: amount, write: false }']) {
      const r2 = parsePluginMapping(SHARED.replace('next_step: { from: amount, write: true }', line), money)
      expect(r2.ok ? [] : r2.errors.join(), line).toContain('お金の欄「amount」')
    }
    // Not money on the type: the pairing is the company's choice, as before.
    expect(parsePluginMapping(SHARED, p).ok).toBe(true)
  })

  it('外へ送る直前に、送る値そのものを確かめる：お金の項目は円の整数の文字か空だけ（件名・対応の印・取り消しも）', () => {
    const notYen = (written: Record<string, string>) => moneyPropertiesNotWholeYen(money, p.mapping, 'deal', written)
    expect(notYen({ amount: '1000.5', dealname: 'x' })).toEqual(['amount'])
    for (const v of ['１０００', '1,000', '1000円', ' 1000', 'op_123', '1e3', '99999999999999999']) expect(notYen({ amount: v }), v).toEqual(['amount'])
    for (const v of ['1000', '-500', '0', '']) expect(notYen({ amount: v }), v).toEqual([])
    // Not money on the type: anything goes out as before.
    expect(moneyPropertiesNotWholeYen(p, p.mapping, 'deal', { amount: '1000.5' })).toEqual([])
  })

  it('プラグインの包みを確かめる時（棚に置く・入れる）にも、同じ対応表を断る', () => {
    const files = {
      ...CRM_SALES,
      types: { ...CRM_SALES.types, deal: CRM_SALES.types.deal.replace('amount:     { label: 金額, kind: number, source: server }', 'amount:     { label: 金額, kind: number, source: server, money: true }') },
      mapping: CRM_SALES.mapping.replace('next_step:  { from: next_step, write: true }', 'next_step:  { from: amount, write: true }').replace('amount:     { from: amount, write: true }', 'amount:     { from: amount, write: false }'),
    }
    expect(files.types.deal).toContain('money: true')
    expect(files.mapping).toContain('next_step:  { from: amount, write: true }')
    const r = validatePluginPackage(files)
    expect(r.ok ? [] : r.errors.join()).toContain('お金の欄「amount」')
    expect(validatePluginPackage({ ...files, mapping: CRM_SALES.mapping }).ok).toBe(true)
  })
})

describe('mapping checks', () => {
  const p = crm()
  const errorsOf = (text: string) => { const r = parsePluginMapping(text, p); return r.ok ? [] : r.errors }

  it('refuses mappings that name what the type does not have, or that could not write back unambiguously', () => {
    expect(errorsOf('deal:\n  fields:\n    budget: { from: amount }\n').join()).toContain('サーバーの欄ではありません')
    expect(errorsOf('deal:\n  fields:\n    confidence: { from: kakudo, write: true, values: { high: s } }\n').join()).toContain('右側は')
    expect(errorsOf('deal:\n  fields:\n    confidence: { from: kakudo, write: true, values: { high: a, top: a } }\n').join()).toContain('書き戻せません')
    // A change is compared with the record by its own fields only (external-writer.ts `notHeld`): a title is never one written.
    expect(errorsOf('deal:\n  fields:\n    title: { from: dealname, write: true }\n').join()).toContain('件名・要約は書き戻せません')
    expect(errorsOf('deal:\n  fields:\n    next_step: { from: x, write: true }\n    amount: { from: x, write: true }\n').join()).toContain('同じ外の項目')
    expect(errorsOf('deal:\n  fields:\n    assignee: { from: owner_id, people: owners }\npeople:\n  owners: { "1": member-a, "2": member-a }\n').join()).toContain('同じメンバー')
    expect(errorsOf('deal:\n  fields:\n    assignee: { from: owner_id, people: owners }\npeople:\n  owners: { "1": 田中 太郎 }\n')).not.toEqual([])
    expect(errorsOf('ticket:\n  fields: {}\n').join()).toContain('対象ではありません')
    expect(errorsOf('deal:\n  visible_to_folder: ../営業\n')).not.toEqual([])
  })

  it('who sees the records is said: a folder or null (全社 on purpose); left out is a problem when saving (records.md "全社 is a choice")', () => {
    const problems = (text: string) => { const r = parsePluginMapping(text, p); if (!r.ok) throw new Error(r.errors.join()); return mappingPlaceProblems(r.value) }
    expect(problems('deal:\n  fields: {}\n').join()).toContain('「deal」の visible_to_folder を書いてください')
    expect(problems('deal:\n  visible_to_folder: null\n  fields: {}\n')).toEqual([])
    expect(problems('deal:\n  visible_to_folder: 営業\n  fields: {}\n')).toEqual([])
    // null reads as the whole company, as an older server reads it.
    const r = parsePluginMapping('deal:\n  visible_to_folder: null\n  fields: {}\n', p)
    expect(r.ok && r.value.objects.deal.visibleToFolder).toBeNull()
  })

  it('a link to an interface is not filled by an import: left out of what runs (no get per record), refused in a new mapping (agy review 12-14)', () => {
    const withInterfaceLink = { ...p, types: { ...p.types, deal: { ...p.types.deal, links: { ...p.types.deal.links, maker: { label: '作り手', target: 'counterpart', targetIsInterface: true, cardinality: 'one' as const } } } } }
    const text = 'deal:\n  visible_to_folder: null\n  fields: {}\n  links:\n    maker: { from_association: companies }\n'
    const r = parsePluginMapping(text, withInterfaceLink)
    if (!r.ok) throw new Error(r.errors.join())
    // A mapping in force with it keeps working: the link is simply not filled, and asks nothing outside.
    expect(r.value.objects.deal.links).toEqual({})
    expect(newMappingProblems(r.value).join()).toContain('「deal」の links の「maker」')
    // A link to a type is filled as before and needs nothing.
    const typed = parsePluginMapping('deal:\n  visible_to_folder: null\n  fields: {}\n  links:\n    customer: { from_association: companies }\n', withInterfaceLink)
    if (!typed.ok) throw new Error(typed.errors.join())
    expect(typed.value.objects.deal.links).toEqual({ customer: { fromAssociation: 'companies' } })
    expect(newMappingProblems(typed.value)).toEqual([])
    // What saving asks includes who sees the records (one list of a new mapping's problems).
    expect(newMappingProblems({ objects: { deal: { ...typed.value.objects.deal, visibleToSaid: false } } }).join()).toContain('visible_to_folder')
  })

  it('write: true needs an update operation for the object', () => {
    const r = parsePluginMapping('ticket:\n  fields:\n    opened: { from: created_at, write: true }\n', use(SUPPORT, DESK))
    expect(r.ok ? [] : r.errors.join()).toContain('書き換える操作がない')
  })

  it("against the outside system's properties: unknown or read-only properties are errors, auto-set ones a warning", () => {
    const props = [
      { name: 'dealname', readOnly: false, options: null }, { name: 'dealstage', readOnly: false, options: ['appointmentscheduled', 'qualifiedtobuy', 'presentationscheduled', 'decisionmakerboughtin'] },
      { name: 'kakudo', readOnly: false, options: ['high', 'medium'] }, { name: 'next_step', readOnly: false, options: null },
      { name: 'closedate', readOnly: false, options: null }, { name: 'amount', readOnly: true, options: null },
      { name: 'owner_id', readOnly: false, options: null },
    ]
    const r = checkMappingAgainstProperties(p.manifest, p.mapping, 'deal', props)
    expect(r.errors.join('\n')).toMatch(/is_closed_won.*ありません/)
    expect(r.errors.join('\n')).toMatch(/amount.*書き換えられない/)
    expect(r.errors.join('\n')).toMatch(/「low」は、つなぎ先の選択肢にありません/)
    expect(r.errors).toHaveLength(3)
    const auto = parsePluginMapping('deal:\n  fields:\n    next_step: { from: stage_probability, write: true }\n', p)
    if (!auto.ok) throw new Error(auto.errors.join())
    expect(checkMappingAgainstProperties(p.manifest, auto.value, 'deal', [{ name: 'stage_probability', readOnly: false, options: null }]).warnings).toHaveLength(1)
  })
})

describe('create operations (milestone 4: log_meeting, create_deal; design 節目4 §3-6)', () => {
  it('every create names the unique outside property its operation id goes to, so a lost answer is looked up, never re-sent', () => {
    expect(crm().manifest.operations.log_meeting).toMatchObject({ correlationProperty: 'acb_operation_id', associationType: 212, createsRecord: false })
    expect(manifestErrors(crmWith('    association_type: 212\n    correlation_property: acb_operation_id\n', '    association_type: 212\n')).join()).toContain('correlation_property')
  })

  it('an attached create fills fixed content slots only, with an association type', () => {
    expect(crm().manifest.operations.log_meeting.content).toEqual({ title: 'hs_meeting_title', body: 'hs_meeting_body', at: 'hs_timestamp' })
    expect(manifestErrors(crmWith('content: { title: hs_meeting_title,', 'content: { amount: amount, title: hs_meeting_title,')).join()).toContain('content の「amount」')
    expect(manifestErrors(crmWith('    association_type: 212\n', '')).join()).toContain('association_type')
  })

  it('creating a record (create_deal) is never automatic: declaration, company mapping and run time', () => {
    const p = crm()
    expect(p.manifest.operations.create_deal.createsRecord).toBe(true)
    expect(effectiveOperationPolicy(p.manifest, 'create_deal', p.mapping)).toBe('prior')
    expect(useErrors({ ...CRM_SALES, manifest: salesWith('  create_deal:\n    who: [viewer, ai]\n', '  create_deal:\n    who: [viewer, ai]\n    policy: auto\n') }, CRM).join()).toContain('自動」にできません')
    const m = parsePluginMapping(`${CRM_SALES.mapping}  create_deal: auto\n`, p)
    expect(m.ok ? [] : m.errors.join()).toContain('自動」にできません')
    expect(effectiveOperationPolicy(p.manifest, 'create_deal', { policy: { create_deal: 'auto' } })).toBe('prior')
  })

  it('the company chooses whether a meeting log is automatic (design §9 q17)', () => {
    const p = crm()
    expect(effectiveOperationPolicy(p.manifest, 'log_meeting', p.mapping)).toBe('auto')
    const m = parsePluginMapping(`${CRM_SALES.mapping}  log_meeting: prior\n`, p)
    if (!m.ok) throw new Error(m.errors.join())
    expect(effectiveOperationPolicy(p.manifest, 'log_meeting', m.value)).toBe('prior')
  })
})

describe('similar records before a create of a record (plugins.md "Similar records", owner decision 2026-11-02)', () => {
  const HUB = readPackage('sample-hub')
  const SIMILAR_LINE = '    similar: { by: [counterpart, name], search: search_deals, status: stage }\n'
  const SEARCH = '    kind: search\n    object: deal\n    counterpart: { object: company, property: associations.company }\n'
  const hubWith = (from: string, to: string) => { expect(HUB.manifest).toContain(from); return { ...HUB, manifest: HUB.manifest.replace(from, to) } }
  const salesUse = (from: string, to: string) => { expect(SALES.manifest).toContain(from); return { ...SALES, manifest: SALES.manifest.replace(from, to) } }

  it('a connector search is read only and no operation; the business plugin\'s similar resolves it, with the 相手 object', () => {
    const hub = valid(HUB).manifest
    expect(hub.searches).toEqual({ search_deals: { label: '似ている取引を探す', object: 'deal', counterpart: { object: 'company', property: 'associations.company' } } })
    expect(hub.operations.search_deals).toBeUndefined()
    const p = use(SALES, HUB)
    expect(p.manifest.operations.create_deal.similar).toEqual({
      by: ['counterpart', 'name'], status: 'stage',
      search: { operation: 'search_deals', label: '似ている取引を探す', object: 'deal', counterpart: { object: 'company', property: 'associations.company' } },
    })
    expect(p.manifest.operations.search_deals).toBeUndefined()
    // Without `similar` nothing changes (by name through the object's search, as before).
    expect(use({ ...SALES, manifest: SALES.manifest.replace(SIMILAR_LINE, '') }, HUB).manifest.operations.create_deal.similar).toBeUndefined()
  })

  it('a connector search needs the object\'s search call, says how it matches a 相手, and takes no write keys', () => {
    expect(useErrors(SALES, hubWith(SEARCH, '    kind: search\n    object: contact\n')).join()).toContain('探す操作の対象には search が要ります')
    expect(useErrors(SALES, hubWith(SEARCH, SEARCH.replace('associations.company', 'associations company'))).join()).toContain('counterpart の property は外の項目名')
    expect(useErrors(SALES, hubWith(SEARCH, SEARCH.replace('object: company,', 'object: ticket,'))).join()).toContain('counterpart の object は objects にある名前')
    expect(useErrors(SALES, hubWith(SEARCH, `${SEARCH}    undo: archive\n`)).join()).toContain('undo')
    expect(useErrors(SALES, hubWith(SEARCH, `${SEARCH}    who: [viewer]\n`)).join()).toContain('業務のプラグインの operations に書きます')
  })

  it('similar: only on a create of a record, by counterpart / name, a choice field as status, a search of the same object', () => {
    const errs = (f: Files, h: Files = HUB) => useErrors(f, h).join('\n')
    expect(errs(salesUse('  refresh_deal:\n    who: [viewer, ai]\n', '  refresh_deal:\n    who: [viewer, ai]\n    similar: { by: [name] }\n'))).toContain('記録を新しく作る操作だけ')
    expect(errs(salesUse(SIMILAR_LINE, '    similar: { by: [] }\n'))).toContain('similar の by は')
    expect(errs(salesUse(SIMILAR_LINE, '    similar: { by: [name, name] }\n'))).toContain('similar の by は')
    expect(errs(salesUse(SIMILAR_LINE, '    similar: { by: [domain] }\n'))).toContain('similar の by は')
    expect(errs(salesUse(SIMILAR_LINE, '    similar: { by: [name], when: always }\n'))).toContain('when')
    expect(errs(salesUse(SIMILAR_LINE, '    similar: { by: [name], status: next_step }\n'))).toContain('選ぶ欄（choice）ではありません')
    expect(errs(salesUse(SIMILAR_LINE, '    similar: { by: [name], search: find_deals }\n'))).toContain('探す操作（kind: search）にありません')
    expect(errs(SALES, hubWith(SEARCH, '    kind: search\n    object: meeting\n'))).toContain('対象「deal」を探すものではありません')
    // By 相手 only, with a search that cannot match one: refused (it would never ask anything).
    expect(errs(salesUse(SIMILAR_LINE, '    similar: { by: [counterpart], search: search_deals }\n'), hubWith(SEARCH, '    kind: search\n    object: deal\n'))).toContain('by のどれでも探せません')
    // The 相手 object must be one of the business plugin's types (its records hold the outside id).
    expect(errs(salesUse('  company: { record_type: customer }\n', ''))).toContain('相手で探すには、対象「company」を objects で')
    // A search is not an operation the business plugin uses directly.
    expect(errs(salesUse('  refresh_deal:\n', '  search_deals:\n    who: [viewer]\n  refresh_deal:\n'))).toContain('探す操作です')
  })
})

describe('who approves (design 節目4 §3-4, §9 q2/q3)', () => {
  it('defaults: the member for the stage and creating a deal, the department manager for the amount; the strictest field wins', () => {
    const p = crm()
    const m = p.mapping
    expect(approverFor(p.manifest, m, 'update_deal', { confidence: 'a' })).toBe('self')
    expect(approverFor(p.manifest, m, 'update_deal', { amount: 1500000 })).toBe('dept_manager')
    expect(approverFor(p.manifest, m, 'update_deal', { confidence: 'a', amount: 1500000 })).toBe('dept_manager')
    expect(approverFor(p.manifest, m, 'create_deal', {})).toBe('self')
  })

  it('what asks only because nobody is there (prepared) is checked by the person themself unless the company named someone; what asked before keeps its approver', () => {
    const p = crm()
    const m = p.mapping
    expect(approverFor(p.manifest, m, 'update_deal', { next_step: '見積' }, [], ['next_step'])).toBe('self')
    expect(approverFor(p.manifest, m, 'update_deal', { next_step: '見積' })).toBe('dept_manager')
    // An amount that asked anyway, with a prepared field: the amount's approver stays.
    expect(approverFor(p.manifest, m, 'update_deal', { next_step: '見積', amount: 1500000 }, [], ['next_step'])).toBe('dept_manager')
    const named = { ...m, approvalBy: { ...m.approvalBy, next_step: 'dept_manager' as const } }
    expect(approverFor(p.manifest, named, 'update_deal', { next_step: '見積' }, [], ['next_step'])).toBe('dept_manager')
    // A prepared closing move is still at least a department manager.
    expect(approverFor(p.manifest, m, 'update_deal', { stage: 'proposal' }, ['stage'], ['stage'])).toBe('dept_manager')
  })

  it('moving the stage to a closing stage needs at least a department manager, whatever the mapping says', () => {
    const p = crm()
    const m = parsePluginMapping('deal:\n  fields:\n    stage: { from: dealstage, write: true, values: { qualifiedtobuy: proposal, closedwon: final } }\napproval_by:\n  stage: self\nclosing_stages: [final]\n', p)
    if (!m.ok) throw new Error(m.errors.join())
    expect(approverFor(p.manifest, m.value, 'update_deal', { stage: 'proposal' })).toBe('self')
    expect(approverFor(p.manifest, m.value, 'update_deal', { stage: 'final' })).toBe('dept_manager')
  })

  it('approval_by names only written fields or create operations, with a known rule', () => {
    const p = crm()
    const bad = parsePluginMapping(`${CRM_SALES.mapping}approval_by:\n  title: self\n  amount: boss\n`, p)
    expect(bad.ok ? [] : bad.errors.join()).toMatch(/title.*書き戻す欄か作る操作|amount.*self \/ dept_manager \/ admin/s)
  })
})
