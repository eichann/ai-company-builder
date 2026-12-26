/** Whom a name the AI read is of (shared/core/run-questions.ts `membersNamed`): a wrong one would go to the wrong person's screen. */
import { expect, it } from 'vitest'
import { membersNamed } from '../../../shared/core/run-questions'

const MEMBERS = ['田中 実', '田中 幸', '佐藤　花', '山田太郎', 'Mori Ken', '森 健', null].map(name => ({ name }))
const named = (written: string) => membersNamed(written, MEMBERS).map(m => m.name)

it('a whole name is one member; a part of it is whoever has it; nothing like it, or a customer (「様」), is nobody', () => {
  for (const [written, found] of [
    ['田中 実さん', ['田中 実']], ['田中実', ['田中 実']], ['田中さん', ['田中 実', '田中 幸']], ['佐藤さん', ['佐藤　花']], ['佐藤様', []], ['佐藤 花 様 ', []], ['花', ['佐藤　花']],
    ['山田先生', ['山田太郎']], ['山', []], ['田', []], ['ｍｏｒｉ', ['Mori Ken']], ['森', ['森 健']], ['中', []], ['原さん', []], ['さん', []], [' ', []],
  ] as const) expect(named(written), written).toEqual(found)
})
