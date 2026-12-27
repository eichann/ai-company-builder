/**
 * What a cell of a file says, by itself, in the ways tables of companies in Japan write it: money given back （1,200） △1,200
 * ▲1,200, a day of an era 令和8年12月27日 R8.12.27, a unit of scale 単位：千円. Only for a cell of a file: on a page the same
 * marks also say up, down and sorted (browser-point.ts). What can be read in two ways is not read. Pure.
 */
import { readCell, said, saysScale } from './browser-point'

/** `by`: how a value below nothing is written; brackets also say 内数 (a part of the row above), so whoever adds them up tells how many there were. */
export interface CellNumber { value: number; by: 'plain' | 'sign' | 'brackets' }

const plain = (text: string): number | null => { const n = readCell({ label: '', kind: 'number' }, text); return n.kind === 'number' ? n.value : null }
/** No other sign beside it: △-1,200 and -(1,200) say nothing sure. */
const BRACKETS = /^¥? ?\(( ?¥? ?\d[\d,.]*(?: ?円)? ?)\)(?: ?円)?$/
const TRIANGLE = /^¥? ?[△▲] ?(¥? ?\d[\d,.]*(?: ?円)?)$/

export function cellNumber(cell: string): CellNumber | null {
  const text = said(cell)
  // Half of a pair (1,200) or another pair of brackets may be a minus somebody meant.
  const value = /^[〔「『‹[]|^[^(]*\)/.test(text) ? null : plain(cell)
  if (value !== null) return { value, by: value < 0 ? 'sign' : 'plain' }
  const inner = BRACKETS.exec(text) ?? TRIANGLE.exec(text)
  const size = inner && plain(inner[1].trim())
  return size === null ? null : { value: -size || 0, by: BRACKETS.test(text) ? 'brackets' : 'sign' }
}

/** Each era by its first and last day: a year past its end (平成32年) is not read. */
const ERAS = [
  { names: ['令和', '令', 'R'], from: '2019-05-01', to: '9999-12-31' },
  { names: ['平成', '平', 'H'], from: '1989-01-08', to: '2019-04-30' },
  { names: ['昭和', '昭', 'S'], from: '1926-12-25', to: '1989-01-07' },
]
const ERA_DAY = /^(令和|平成|昭和|[令平昭RHS])\.? ?(元|\d{1,2}) ?(?:年|[-/.]) ?(\d{1,2}) ?(?:月|[-/.]) ?(\d{1,2})(?!\d)/i

/** YYYY-MM-DD; null for one without a year. */
export function cellDay(cell: string): string | null {
  const text = said(cell)
  const era = ERA_DAY.exec(text)
  const of = era && ERAS.find(e => e.names.includes(era[1].toUpperCase()))
  const written = era && of ? `${Number(of.from.slice(0, 4)) - 1 + (era[2] === '元' ? 1 : Number(era[2]))}-${era[3]}-${era[4]}${text.slice(era[0].length).replace(/^ ?日/, ' ')}` : text
  const read = readCell({ label: '', kind: 'date' }, written)
  return read.kind !== 'date' || (of && (read.value < of.from || read.value > of.to)) ? null : read.value
}

/** A scale in a heading or a line beside the rows, also of what nobody listed (単位：千株). */
export const saysAnyScale = (cell: string): boolean => saysScale(cell) || /単位.*[十百千万億兆割%]/.test(said(cell))

const YEN = '[十百千万億]*円'
const ALONE = new RegExp(`^\\(?単位 ?:? ?(${YEN})\\)?$`)
const OF_COLUMN = new RegExp(`[(〔]\\s*(?:単位 ?:? ?)?(${YEN})\\s*[)〕]$`)
/** 「単位：千円」 as the whole of a cell: what the table is said to be written in. */
export const unitAlone = (cell: string): string | null => ALONE.exec(said(cell))?.[1] ?? null
/** 「売上（千円）」, or 「（千円）」 under or over the name; null when the rest of it says a scale too. */
export function unitOfColumn(heading: string): string | null {
  const is = OF_COLUMN.exec(said(heading))
  return is && !saysAnyScale(said(heading).slice(0, is.index)) ? is[1] : null
}
const UNIT_ONLY = /^\(?[十百千万億]+円\)?$/
/** 「千円」 as the whole of a cell of a row (a column of units): each row may be in another one. */
export const unitInRow = (cell: string): boolean => cell.includes('円') && UNIT_ONLY.test(said(cell))
