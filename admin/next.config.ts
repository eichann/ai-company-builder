import path from "path";
import type { NextConfig } from "next";

// /api/* is forwarded to the API server by src/proxy.ts (read at runtime),
// not by `rewrites()` here, which `next build` would freeze into the image.

/**
 * The console's own pages may not be shown inside another page (audit 2026-12-05 中3): a page
 * elsewhere could lay the console invisibly over its own buttons and have an admin press
 * 「すべての鍵を止める」 or a role change (clickjacking). The console frames none of its own pages.
 * Not on /api, the manuals and the phone page (/m): those are the API server's answers, with their own headers
 * (server/src/routes/manual.ts, server/src/routes/phone.ts).
 */
export const ADMIN_PAGE_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
];
export const ADMIN_PAGE_SOURCE = "/((?!api(?:/|$)|manual(?:/|$)|manual-admin(?:/|$)|m(?:/|$)).*)";

const nextConfig: NextConfig = {
  // Self-contained server (.next/standalone) for the production image.
  output: "standalone",
  // Monorepo: trace dependencies from the workspace root so the standalone
  // output includes packages pnpm links from the root node_modules.
  outputFileTracingRoot: path.join(__dirname, ".."),
  poweredByHeader: false,
  async headers() {
    return [{ source: ADMIN_PAGE_SOURCE, headers: ADMIN_PAGE_HEADERS }];
  },
};

export default nextConfig;
