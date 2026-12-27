// A reporter for node's test runner that writes one JSON line per test: its full name, how it ended, why it failed.
// Used by os-parity.mjs, which runs one file per process, so a line needs no file name.
export default async function* lines(source) {
  const names = []
  for await (const { type, data } of source) {
    if (type === 'test:start') { names.length = data.nesting; names[data.nesting] = data.name }
    if (type !== 'test:pass' && type !== 'test:fail') continue
    if (data.details?.type === 'suite') continue
    const status = data.skip !== undefined || data.todo !== undefined ? 'skipped' : type === 'test:pass' ? 'passed' : 'failed'
    const error = data.details?.error
    yield `${JSON.stringify({
      name: [...names.slice(0, data.nesting), data.name].join(' > '),
      status,
      ...(typeof data.skip === 'string' ? { why: data.skip } : {}),
      ...(status === 'failed' ? { why: String(error?.cause?.message ?? error?.message ?? error).slice(0, 1500), stack: String(error?.cause?.stack ?? '').slice(0, 1500) } : {}),
    })}\n`
  }
}
