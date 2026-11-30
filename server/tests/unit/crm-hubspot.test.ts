/**
 * HubSpot's wire format, now kept in one adapter (adapters/crm-hubspot.ts, owner decision D13): what the
 * import, the operations, similar records, the mapping check and outbound mail send and read must stay
 * exactly what those services built inline before (main 50e447b9). The fake HubSpot accepts more than the
 * real one (it ignores a filter's operator, a sort's direction, a number-or-string account id), so these
 * shapes are pinned here rather than through it.
 */
import { describe, expect, it } from 'vitest'
import { hubspotWire as wire } from '../../src/adapters/crm-hubspot'

describe("HubSpot's wire format", () => {
  it('builds the import search: one AND group of the pipelines and the window, newest first, the cursor only when there is one', () => {
    const filters = [
      { property: wire.pipeline, is: 'one-of' as const, values: ['p1', 'p2'] },
      { property: wire.lastModified, is: 'at-least' as const, value: '1700000000000' },
    ]
    expect(JSON.stringify(wire.searchBody({ anyOf: [filters], properties: ['dealname', 'hs_lastmodifieddate'], newestFirst: true, limit: 100, after: null })))
      .toBe(JSON.stringify({
        filterGroups: [{ filters: [
          { propertyName: 'pipeline', operator: 'IN', values: ['p1', 'p2'] },
          { propertyName: 'hs_lastmodifieddate', operator: 'GTE', value: '1700000000000' },
        ] }],
        properties: ['dealname', 'hs_lastmodifieddate'],
        sorts: [{ propertyName: 'hs_lastmodifieddate', direction: 'DESCENDING' }], limit: 100,
      }))
    expect(wire.searchBody({ anyOf: [], properties: [], newestFirst: true, limit: 5, after: '200' }))
      .toEqual({ filterGroups: [], properties: [], sorts: [{ propertyName: 'hs_lastmodifieddate', direction: 'DESCENDING' }], limit: 5, after: '200' })
  })

  it('builds the similar-records and correlation searches: one group per condition, words as *word* tokens, no sort', () => {
    expect(JSON.stringify(wire.searchBody({
      anyOf: [[{ property: 'associations.company', is: 'equal', value: '42' }], [{ property: 'dealname', is: 'has-word', word: '見積' }]],
      properties: ['dealname'], limit: 20,
    }))).toBe(JSON.stringify({
      filterGroups: [
        { filters: [{ propertyName: 'associations.company', operator: 'EQ', value: '42' }] },
        { filters: [{ propertyName: 'dealname', operator: 'CONTAINS_TOKEN', value: '*見積*' }] },
      ],
      properties: ['dealname'], limit: 20,
    }))
    expect(wire.maxSearchGroups).toBe(5)
  })

  it('builds gets, updates and creates as before (a create attached by its association type)', () => {
    expect(new URLSearchParams(wire.getQuery({ idProperty: 'acb_operation_id', properties: ['acb_operation_id'] }) as Record<string, string>).toString())
      .toBe('idProperty=acb_operation_id&properties=acb_operation_id')
    expect(wire.getQuery({ properties: wire.idOnly, associations: wire.contacts.association })).toEqual({ properties: 'hs_object_id', associations: 'contacts' })
    expect(wire.getQuery({ properties: ['a', 'b'], associations: ['companies'] })).toEqual({ properties: ['a', 'b'], associations: ['companies'] })
    expect(wire.updateBody({ dealstage: 'x' })).toEqual({ properties: { dealstage: 'x' } })
    expect(JSON.stringify(wire.createBody({ hs_meeting_title: 't' }, { id: '7', associationType: 212 }))).toBe(JSON.stringify({
      properties: { hs_meeting_title: 't' },
      associations: [{ to: { id: '7' }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 212 }] }],
    }))
    expect(wire.createBody({ dealname: 'd' }, null)).toEqual({ properties: { dealname: 'd' } })
    expect(wire.contacts.properties).toEqual(['email', 'firstname', 'lastname'])
  })

  it('reads answers as before: the account, objects with their associated plain ids, pages, a contact, the property list', () => {
    expect(wire.accountOf({ portalId: 123 })).toBe('123')
    expect(wire.accountOf({ portalId: '456' })).toBe('456')
    expect(wire.accountOf({ portalId: null })).toBeNull()
    expect(wire.objectOf({ id: '1', properties: { a: 'x' }, associations: { contacts: { results: [{ id: 2 }, { id: 'bad/id' }, 'x'] } } }))
      .toEqual({ id: '1', properties: { a: 'x' }, associations: { contacts: ['2'] } })
    expect(wire.objectOf({ id: 1, properties: {} })).toBeNull()
    expect(wire.objectOf({ id: '1' })).toBeNull()
    expect(wire.idOf({ id: '9' })).toBe('9')
    expect(wire.idOf({ id: 9 })).toBeNull()
    expect(wire.updatedAtOf({ updatedAt: '2026-01-01T00:00:00Z' })).toBe('2026-01-01T00:00:00Z')
    expect(wire.searchPage({ results: [{ id: '1' }], paging: { next: { after: '100' } }, total: 250 })).toEqual({ items: [{ id: '1' }], next: '100', total: 250 })
    expect(wire.searchPage({ total: '3' })).toEqual({ items: null, next: null, total: null })
    expect(wire.contactOf({ email: ' a@b.example ', firstname: '太郎', lastname: '山田' })).toEqual({ email: 'a@b.example', name: '山田 太郎' })
    expect(wire.contactOf({ email: '', firstname: ' ', lastname: null })).toEqual({ email: null, name: null })
    expect(wire.propertyList({ results: [
      { name: 'dealstage', type: 'enumeration', options: [{ value: 'a' }, { value: 'b' }] },
      { name: 'hubspot_owner_id', type: 'enumeration', externalOptions: true, options: [{ value: '1' }] },
      { name: 'hs_prob', type: 'number', calculated: true },
      { name: 'locked', type: 'string', modificationMetadata: { readOnlyValue: true } },
      { type: 'string' },
    ] })).toEqual([
      { name: 'dealstage', readOnly: false, options: ['a', 'b'] },
      { name: 'hubspot_owner_id', readOnly: false, options: null },
      { name: 'hs_prob', readOnly: true, options: null },
      { name: 'locked', readOnly: true, options: null },
    ])
    expect(wire.propertyList({ results: 'x' })).toBeNull()
  })
})
