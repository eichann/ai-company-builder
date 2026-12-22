/**
 * 書き出すデモには見本（作りもの）のデータしか入れない (owner decision 12-18, the demo without ACB).
 *
 * A demo HTML leaves the FDE's hands — it is mailed to a client, opened on a phone, forwarded. So the export
 * refuses (1) a data source that is not the plugin's sample set (`<id>.sample.json` / `<id>@<version>.sample.json`)
 * and (2) any real-looking mail address or phone number in what goes into the file (the script, the recorded AI
 * outputs, the screens) that the sample itself does not hold. Reserved example domains (RFC 2606/6761:
 * example.com/net/org, *.example, *.test, *.invalid, *.localhost) never count as real.
 */
import { basename } from 'node:path'

/** The sample set's file names (sample-data.ts, the kit's `dataFor`). */
export const SAMPLE_DATA_NAME_RE = /^[a-z0-9][a-z0-9-]*(?:@\d+\.\d+\.\d+)?\.sample\.json$/

/** Why `path` is not the sample set, or null. */
export function dataSourceProblem(path: string): string | null {
  return SAMPLE_DATA_NAME_RE.test(basename(path))
    ? null
    : `デモには見本データ（<id>.sample.json）しか使えません: ${basename(path)}。本物の会社のデータや、そこから書き出したものは入れられません`
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g
// Japanese numbers as people write them (03-1234-5678, 090-1234-5678, 09012345678, +81 90 1234 5678).
const PHONE_RE = /\+81[-\s(]*\d{1,4}[-\s)]*\d{1,4}[-\s]*\d{3,4}|(?<![\d.-])0\d{1,4}-\d{1,4}-\d{3,4}(?![\d-])|(?<![\d.-])0[5789]0\d{8}(?!\d)/g
const RESERVED_DOMAIN_RE = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/i

/**
 * What only looks like a mail address: a version's file (`sales-closing@0.1.0.demo.html`, `react@18.2.0.min.js`) or a
 * retina picture (`icon@2x.png`). Only the domain side decides, and only by what no mail domain has: a first label that
 * is a version or `2x`, or a last one that is a file's extension and no top-level domain (`.md` is one, so it is not here).
 */
const NOT_A_TLD_RE = /\.(?:html?|json|m?js|css|png|jpe?g|gif|svg|webp|ya?ml|tsx?|txt|pdf|map)$/i
const notMail = (address: string): boolean => {
  const domain = address.slice(address.lastIndexOf('@') + 1)
  return /^\d+(?:x|\.\d+)(?:\.|$)/i.test(domain) || NOT_A_TLD_RE.test(domain)
}

export const emailsIn = (text: string): string[] => [...text.matchAll(EMAIL_RE)].map(m => m[0]).filter(e => !notMail(e))
export const phonesIn = (text: string): string[] => [...text.matchAll(PHONE_RE)].map(m => m[0])
const digits = (s: string) => s.replace(/\D/g, '').replace(/^81/, '0')

/**
 * Each real-looking contact in `sources` that the sample does not hold, as a sentence (where, what).
 * `sampleText` is the sample set's own text: what it holds is the sample's, whatever it looks like.
 */
export function strayContacts(sampleText: string, sources: Array<{ where: string; text: string }>): string[] {
  const sampleEmails = new Set(emailsIn(sampleText).map(e => e.toLowerCase()))
  const samplePhones = new Set(phonesIn(sampleText).map(digits))
  const out: string[] = []
  for (const { where, text } of sources) {
    for (const e of new Set(emailsIn(text))) {
      const domain = e.slice(e.lastIndexOf('@') + 1)
      if (!RESERVED_DOMAIN_RE.test(domain) && !sampleEmails.has(e.toLowerCase())) out.push(`${where}: 見本にないメールアドレス「${e}」（作りものには example.com などの例示用のドメインを使ってください）`)
    }
    for (const p of new Set(phonesIn(text))) {
      if (!samplePhones.has(digits(p))) out.push(`${where}: 見本にない電話番号「${p}」（作りものの番号は見本データに書いてから使ってください）`)
    }
  }
  return out
}
