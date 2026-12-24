/**
 * Which link of a new record takes the 相手 of the meeting it was prepared from: the type's one link of a single record
 * that accepts the 相手's type. None, or more than one, and nothing is guessed: null. An `origin` link (where the record
 * came from) is never it.
 */
import { implementsInterface, type TypeDefinition } from './record-types'

export function counterpartLinkOf(type: Pick<TypeDefinition, 'links'>, counterpart: Pick<TypeDefinition, 'name' | 'implements'>): string | null {
  const taking = Object.entries(type.links).filter(([, l]) => l.cardinality === 'one' && !l.origin
    && (l.targetIsInterface ? implementsInterface(counterpart, l.target) : l.target === counterpart.name))
  return taking.length === 1 ? taking[0][0] : null
}
