/**
 * Import first (before the composition) in a test of the routes that needs this server to hand works to the cloud: the
 * operator's switch and a runner that never answers (nothing listens there), so whether a member is connected stays unknown.
 */
import { generateKeyPairSync } from 'crypto'

process.env.CLOUD_RUNNER_KEY = 'k'.repeat(40)
process.env.CLOUD_RUNNER_URL = 'https://127.0.0.1:9'
process.env.CLOUD_RUNNER_SIGNING_KEY = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
process.env.CLOUD_RUNNER_WORKS = 'on'
