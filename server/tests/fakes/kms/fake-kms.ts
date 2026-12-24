/**
 * A fake AWS KMS on this machine, spoken to by the real SDK (adapters/kms-key-wrapper.ts): Encrypt and Decrypt of a
 * 32-byte data key, bound to the key's ARN and the exact encryption context, as the KMS binds them. `mode` makes it
 * answer as a KMS that is stopped, refuses, is busy, fails or never answers. No AWS account, key or network.
 */
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'

export type FakeKmsMode = 'ok' | 'disabled' | 'denied' | 'bad-signature' | 'busy' | 'error' | 'silent'

const FAILURES: Partial<Record<FakeKmsMode, [number, string]>> = {
  disabled: [400, 'DisabledException'],
  denied: [400, 'AccessDeniedException'],
  'bad-signature': [400, 'UnrecognizedClientException'],
  busy: [400, 'ThrottlingException'],
  error: [500, 'KMSInternalException'],
}

/** What an answer quotes that must never reach a log or a member. */
export const FAKE_KMS_MESSAGE = 'User: arn:aws:iam::000000000000:user/fake-name is not authorized on this key'

export class FakeKms {
  mode: FakeKmsMode = 'ok'
  /** Requests received, by operation, and the encryption context each carried. */
  readonly calls: Array<{ op: string; context: Record<string, string>; authorization: string }> = []
  /** From this many calls on, `mode` becomes `then` (a KMS that goes away halfway). */
  failAfter: { calls: number; then: FakeKmsMode } | null = null
  private server!: Server

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const op = String(req.headers['x-amz-target']).replace('TrentService.', '')
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { KeyId: string; Plaintext?: string; CiphertextBlob?: string; EncryptionContext: Record<string, string> }
        this.calls.push({ op, context: body.EncryptionContext, authorization: String(req.headers.authorization) })
        if (this.failAfter && this.calls.length > this.failAfter.calls) this.mode = this.failAfter.then
        if (this.mode === 'silent') return
        const answer = (status: number, json: object) => {
          res.writeHead(status, { 'content-type': 'application/x-amz-json-1.1' })
          res.end(JSON.stringify(json))
        }
        const failed = FAILURES[this.mode]
        if (failed) return answer(failed[0], { __type: failed[1], message: FAKE_KMS_MESSAGE })
        const bound = JSON.stringify(Object.entries(body.EncryptionContext).sort())
        if (op === 'Encrypt') {
          const blob = Buffer.from(JSON.stringify({ key: body.KeyId, bound, data: body.Plaintext })).toString('base64')
          return answer(200, { KeyId: body.KeyId, CiphertextBlob: blob })
        }
        const blob = JSON.parse(Buffer.from(body.CiphertextBlob!, 'base64').toString('utf8')) as { key: string; bound: string; data: string }
        if (blob.key !== body.KeyId) return answer(400, { __type: 'IncorrectKeyException', message: FAKE_KMS_MESSAGE })
        if (blob.bound !== bound) return answer(400, { __type: 'InvalidCiphertextException' })
        answer(200, { KeyId: body.KeyId, Plaintext: blob.data })
      })
    })
    await new Promise<void>(done => this.server.listen(0, '127.0.0.1', done))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>(done => this.server.close(() => done()))
  }
}
