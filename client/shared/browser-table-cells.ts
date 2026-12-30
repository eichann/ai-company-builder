/**
 * What a cell of a file says, by itself, in the ways tables of companies in Japan write it: a plain amount, ▲1,200, a day of
 * an era 令和8年12月27日 R8.12.27, a unit of scale 単位：千円. Only for a cell of a file: on a page the same marks also say up,
 * down and sorted (browser-point.ts). A number with any word or mark beside it (1,200円（税込）, 取消 1,200円, (1,200)) is not
 * read here: what is to be done with it is an AI's to say, by the form it is written in (`cellShape`). Pure.
 */
import { numberOf, said, saysScale, wholeDay, wholeNumber } from './browser-point'

const TRIANGLE = /^¥? ?[△▲] ?(?=[¥\d])/

/** The number the whole cell is; `signed`: it has a minus or ▲. */
export function cellNumber(cell: string): { value: number; signed: boolean } | null {
  const text = said(cell)
  const size = text.replace(TRIANGLE, '')
  const value = wholeNumber(size)
  // △-1,200 says nothing sure.
  if (value === null || (size !== text && value < 0)) return null
  return size === text ? { value, signed: value < 0 } : { value: -value || 0, signed: true }
}

/** How a cell that is no plain number is written: its number as N. `number`: that number, without a sign; null: none, or one no sum may take as it is (a scale: 1.2万, 12%, 500K). */
export interface CellShape { shape: string; number: number | null }
/** A scale right after a number: it is not the number it seems. */
export const scaleAfter = (after: string): boolean => /^ ?(?:[十百千万億兆割分厘%‰]|[KMB]n?(?!\p{Script=Latin}))/iu.test(after)
/** Null: more than one number, one that cannot be read for certain, or letters on it (A1200): nobody can say what to do with it. */
export function cellShape(cell: string): CellShape | null {
  const text = said(cell)
  const runs = [...text.matchAll(/\p{N}+(?:[.,]\p{N}+)*/gu)]
  if (text === '' || runs.length > 1) return null
  if (runs.length === 0) return { shape: text, number: null }
  const [run] = runs
  const number = numberOf(run[0])
  if (number === null || /\p{Script=Latin}-?$/u.test(text.slice(0, run.index))) return null
  const after = text.slice(run.index + run[0].length)
  const shape = `${text.slice(0, run.index)}N${after}`
  return { shape, number: saysScale(shape) || scaleAfter(after) ? null : number }
}
/** A minus of some kind is right before the number or after it (取消 -N円, ▼N, マイナスN, N-): adding it might mean either. */
export const saysMinus = (shape: string): boolean => /(?:[-△▲▽▼]|マイナス) ?(?:\p{Sc} ?)?\(?(?:\p{Sc} ?)?N|N(?: ?円)?-(?![\p{L}\p{N}])/u.test(shape)
/** An amount by the look of it: with a currency or in brackets. */
export const saysAmount = (cell: string): boolean => { const s = cellShape(cell); return s !== null && s.number !== null && /\p{Sc}|N ?円|^\(N\)$/u.test(s.shape) }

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
  const day = wholeDay(written)
  return day === null || (of && (day < of.from || day > of.to)) ? null : day
}

/** A scale in a heading or a line beside the rows, also of what nobody listed (単位：千株). */
export const saysAnyScale = (cell: string): boolean => saysScale(cell) || /単位.*[十百千万億兆割%]/.test(said(cell))

const YEN = '[十百千万億]*円'
const ALONE = new RegExp(`^\\(?単位 ?:? ?(${YEN})\\)?$`)
const OF_COLUMN = new RegExp(`[(〔]\\s*(?:単位 ?:? ?)?(${YEN})\\s*[)〕]$`)
const PLACES: Record<string, number> = { 十: 1, 百: 2, 千: 3, 万: 4, 億: 8 }
/** The power of ten one of a yen unit is (円 0, 千円 3, 百万円 6); null: no unit of yen. */
export const yenPower = (unit: string): number | null => {
  const is = new RegExp(`^(${YEN})$`).exec(said(unit))
  return is && [...is[1].slice(0, -1)].reduce((n, c) => n + PLACES[c], 0)
}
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
