import { normalizeEmail } from '../../../shared/core/mail'
import { hashCanonical } from '../../lib/content-hash'

/**
 * An address as the inbox keeps a writer (`InboxMessageRow.fromDigest`): a digest of the normalized address, never the
 * address (the inbox's tables hold pointers and times only; the address lives on the owner's record). Not an address → null.
 */
export function writerKey(address: unknown): string | null {
  const a = normalizeEmail(address)
  return a ? hashCanonical(`inbox-writer\n${a}`) : null
}
