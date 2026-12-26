/** One request to a Hono app under test, as the app sends it: JSON both ways (`body` is null where the answer is a page). */
export async function jsonRequest(
  app: { request: (url: string, init: RequestInit) => Response | Promise<Response> }, url: string,
  o: { method: string; body?: unknown; token?: string; headers?: Record<string, string> },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ status: number; body: any; text: string; headers: Headers }> {
  const res = await app.request(url, {
    method: o.method,
    headers: { 'Content-Type': 'application/json', ...o.headers, ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) },
    ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
  })
  const text = await res.text()
  let body = null
  try { body = JSON.parse(text) } catch { /* a page */ }
  return { status: res.status, body, text, headers: res.headers }
}
