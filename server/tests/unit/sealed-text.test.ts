import { describe, expect, it } from 'vitest'
import { createTextSealer } from '../../src/adapters/sealed-text'

describe('封をした文字（カーソル）は、この server が同じ相手に渡したものだけが開く', () => {
  const sealer = createTextSealer('a-secret-of-this-server-0123456789', 'changes.since cursor')

  it('opens what it sealed, for the same context, and shows nothing of it', () => {
    const sealed = sealer.seal('123456', 'co\np\nu\ndeal')
    expect(sealed).not.toContain('123456')
    expect(sealer.open(sealed, 'co\np\nu\ndeal')).toBe('123456')
    // A new random start each time: two seals of the same number cannot be told equal.
    expect(sealer.seal('123456', 'co\np\nu\ndeal')).not.toBe(sealed)
  })

  it('does not open for another context, another purpose or secret, or once changed', () => {
    const sealed = sealer.seal('42', 'co\np\nu\ndeal')
    expect(sealer.open(sealed, 'co\np\nu\ntask')).toBeNull()
    expect(createTextSealer('a-secret-of-this-server-0123456789', 'another purpose').open(sealed, 'co\np\nu\ndeal')).toBeNull()
    expect(createTextSealer('another-secret-0123456789abcdef', 'changes.since cursor').open(sealed, 'co\np\nu\ndeal')).toBeNull()
    const last = sealed.at(-1) === 'A' ? 'B' : 'A'
    expect(sealer.open(sealed.slice(0, -1) + last, 'co\np\nu\ndeal')).toBeNull()
    for (const made of ['42', '', 'x'.repeat(60), '!'.repeat(50)]) expect(sealer.open(made, 'co\np\nu\ndeal')).toBeNull()
  })
})
