// A meeting's title says a company's or a まとまり's name only as a whole name: the guess 「『…』の会議ですか？」 rests on it.
import { describe, expect, it } from 'vitest'
import { companiesNamed, companiesWritten, namesBundle } from '../../src/services/meeting-names'

const named = (title: string, ...companies: string[]) => [...companiesNamed(companies)(title)]

describe('a name in a meeting\'s title', () => {
  it('is found beside the words titles put there, with or without 株式会社, in either width', () => {
    for (const title of ['NTT様 定例', '【NTT】ご相談', 'ＮＴＴ研修の打合せ', '第3回NTTとの会議', '株式会社NTT 商談', '12/3 NTT']) expect(named(title, 'NTT株式会社'), title).toEqual(['NTT株式会社'])
    expect(named('株式会社サンプル様ご相談', '株式会社サンプル')).toEqual(['株式会社サンプル'])
    expect(named('A社 研修のご相談', 'A社')).toEqual(['A社'])
  })
  it('is not found inside a longer name', () => {
    for (const title of ['NTTデータ 定例', 'NTT-ME様', 'NTT東日本 商談', '東NTT 定例', 'NTTX']) expect(named(title, 'NTT株式会社'), title).toEqual([])
    expect(named('三菱商事様 定例', '三菱商')).toEqual([])
  })
  it('the longer of two known names wins', () => {
    expect(named('NTT データ 定例', 'NTT', 'NTT データ')).toEqual(['NTT データ'])
  })
  it('a まとまり by the same rule, either title inside the other', () => {
    expect(namesBundle('A社 研修導入 定例', 'A社 研修導入')).toBe(true)
    expect(namesBundle('研修導入', 'A社様 研修導入（2期）')).toBe(true)
    expect(namesBundle('NTTデータ 定例', 'NTT')).toBe(false)
  })
  it('a company written with its form is read from the title, up to the title\'s own words; one without a form is not guessed', () => {
    for (const title of ['架空テクノ株式会社 2回目', '株式会社架空テクノ様 ご相談', '【架空テクノ（株）】打合せ', '第2回 株式会社 架空テクノとの会議']) expect(companiesWritten(title), title).toEqual(['架空テクノ'])
    for (const title of ['架空テクノ 2回目', '株式会社設立のご相談', '定例']) expect(companiesWritten(title), title).not.toContain('架空テクノ')
    expect(companiesWritten('架空テクノ 2回目')).toEqual([])
  })
})
