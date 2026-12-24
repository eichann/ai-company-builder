// A meeting's title says a company's or a まとまり's name only as a whole name: the guess 「『…』の会議ですか？」 rests on it.
import { describe, expect, it } from 'vitest'
import { bundleNaming, companiesNamed, companiesWritten, goesOnFrom } from '../../src/services/meeting-names'

const namesBundle = (...of: Parameters<typeof bundleNaming>) => bundleNaming(...of).said !== null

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
  it('a name goes on from another when it begins with it, or holds a telling one', () => {
    const on = (longer: string, shorter: string) => goesOnFrom(bundleNaming('', longer), bundleNaming('', shorter))
    expect(on('生成AI研修 2期（株式会社架空）', '生成AI研修（株式会社架空）')).toBe(true)
    expect(on('架空社 生成AI研修 2期', '生成AI研修')).toBe(true)
    expect(on('研修 2期', '研修')).toBe(true)
    expect(on('生成AI研修', '研修')).toBe(false)
    expect(on('生成AI研修（株式会社架空）', '生成AI研修')).toBe(false)
  })

  it('a まとまり named with its company in brackets is said by the rest, when the rest tells it from the others', () => {
    const meeting = '生成AI研修 2期のお打ち合わせ（架空ラーニング株式会社）'
    // The company written with its form, or the まとまり's own company however it is written.
    for (const bundle of ['生成AI研修 2期（架空ラーニング株式会社）', '【株式会社架空ラーニング様】生成AI研修 2期']) expect(namesBundle(meeting, bundle), bundle).toBe(true)
    for (const bundle of ['生成AI研修 2期(架空ラーニング)', '【架空ラーニング様】生成AI研修 2期']) {
      expect(namesBundle(meeting, bundle, ['架空ラーニング株式会社']), bundle).toBe(true)
      // Not known to be a company: the bracket stays (it may be what tells this まとまり from another).
      expect(namesBundle(meeting, bundle), bundle).toBe(false)
    }
    // The same company's other まとまり is not said: the meeting then has one まとまり by name, not a tie.
    expect(namesBundle(meeting, 'プロンプト研修（架空ラーニング株式会社）')).toBe(false)
    // A rest that is only the words of a kind of meeting, or too short, is in every title: no point for it.
    for (const bundle of ['研修（架空ラーニング株式会社）', '研修 2期（架空ラーニング株式会社）', '定例会議（架空ラーニング株式会社）', 'AI（架空ラーニング株式会社）']) {
      expect(namesBundle(`${bundle.replace(/（.*）/, '')}のお打ち合わせ`, bundle), bundle).toBe(false)
    }
    // Still a whole name: a longer one beginning with the rest is not it.
    expect(namesBundle('生成AI研修 2期生向けのご相談', '生成AI研修 2期（架空ラーニング株式会社）')).toBe(false)
    expect(namesBundle('生成AI研修 3期のご相談', '生成AI研修 2期（架空ラーニング株式会社）')).toBe(false)
    // A bracket that is not a company is never left out.
    expect(namesBundle('生成AI研修（3期）のお打ち合わせ', '生成AI研修（2期）')).toBe(false)
    expect(namesBundle('生成AI研修（初級編）のお打ち合わせ', '生成AI研修（上級編）', ['架空ラーニング株式会社'])).toBe(false)
    expect(namesBundle('生成AI研修 定例', '生成AI研修（大阪）')).toBe(false)
  })
  it('a company written with its form is read from the title, up to its honorific; one without a form is not guessed', () => {
    for (const title of ['架空テクノ株式会社 2回目', '株式会社架空テクノ様 ご相談', '【架空テクノ（株）】打合せ', '第2回 株式会社 架空テクノ 会議']) expect(companiesWritten(title), title).toEqual(['架空テクノ'])
    for (const title of ['架空テクノ 2回目', '株式会社設立のご相談', '定例']) expect(companiesWritten(title), title).not.toContain('架空テクノ')
    expect(companiesWritten('架空テクノ 2回目')).toEqual([])
    // Never cut to a shorter company's name.
    expect(companiesWritten('株式会社架空の森様 打ち合わせ')).toEqual(['架空の森'])
    expect(companiesWritten('株式会社架空テクノ研修所との会議')).not.toContain('架空テクノ')
  })
})
