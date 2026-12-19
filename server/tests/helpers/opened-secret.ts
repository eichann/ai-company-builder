/**
 * Tests read an opened credential the only way the server can: by putting it into a request header
 * (ports/opened-secret.ts `withSecretHeader`) and reading that header back.
 */
import { secretNotYetSealed, withSecretHeader, type OpenedSecret } from '../../src/ports/opened-secret'

/** The text of an opened credential (null stays null). */
export function textOf(secret: OpenedSecret): string
export function textOf(secret: OpenedSecret | null): string | null
export function textOf(secret: OpenedSecret | null): string | null {
  return secret === null ? null : withSecretHeader({}, 'x-test', secret).headers['x-test']
}

/** A credential for a test's fake (as a service would have answered with it). */
export const testSecret = (value: string): OpenedSecret => secretNotYetSealed(value)
