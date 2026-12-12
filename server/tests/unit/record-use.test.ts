/**
 * 「最初の形」 (shared/core/record-use.ts): a shape names every switch (the type says so) with a value that switch
 * takes — 裏で読む is 会議's alone, so a shape cannot start やること 「裏で読む」.
 */
import { describe, expect, it } from 'vitest'
import { isRecordSwitchValue, RECORD_SWITCHES } from '../../shared/core/record-switches'
import { STARTING_SHAPE_IDS, STARTING_SHAPES } from '../../shared/core/record-use'

describe('starting shapes', () => {
  it.each(STARTING_SHAPE_IDS)('%s gives each switch a value it takes', (shape) => {
    for (const which of RECORD_SWITCHES) expect(isRecordSwitchValue(which, STARTING_SHAPES[shape].defaults[which]), which).toBe(true)
  })
})
