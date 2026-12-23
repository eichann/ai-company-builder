import { NextResponse, type NextRequest } from 'next/server'

// Forwards /api/* to the API server. In production Caddy routes /api/* to the
// API before it reaches the admin; without a reverse proxy (local dev, a bare
// `docker compose up`) the admin must forward it itself. An external rewrite
// is a transparent HTTP proxy, so the auth Set-Cookie headers pass through.
//
// This lives here rather than in next.config.ts `rewrites()` on purpose:
// rewrites are evaluated by `next build` and written into the build output,
// so a production image would keep whatever API_PROXY_URL was set (or not) at
// build time. Proxy runs per request, so the variable is read at runtime.
//
// /manual and /manual/* (the user manual, served by the API to signed-in accounts: server.md "The
// user manual") go the same way, so the public address shows it behind a Caddy that sends only /api/*
// to the API; the rewrite passes the browser's session cookie on, as for /api/*. So do /manual-admin and
// /manual-admin/* (the administrator guide, for owners and admins: server.md "The administrator guide"). And /m, /m/* (the
// phone page, server/src/routes/phone.ts: 任せた仕事 and approvals from a phone, for the member's own session).
export function proxy(request: NextRequest) {
  const target = process.env.API_PROXY_URL || 'http://localhost:3001'
  const url = new URL(request.nextUrl.pathname + request.nextUrl.search, target)
  return NextResponse.rewrite(url)
}

export const config = {
  matcher: ['/api/:path*', '/manual', '/manual/:path*', '/manual-admin', '/manual-admin/:path*', '/m', '/m/:path*'],
}
