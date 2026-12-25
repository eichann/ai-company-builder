export class DemoRefused extends Error {
  constructor(readonly problems: string[]) { super(['デモを書き出せません:', ...problems.map(p => `- ${p}`)].join('\n')) }
}
