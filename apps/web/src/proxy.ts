import { NextResponse, type NextRequest } from "next/server";
import { widget } from "@agentops/server";
// A per-request nonce: only scripts this server wrote can run.
export async function proxy(req: NextRequest) {
  // Only the website chat may be framed, and only by the sites its owner listed.
  const chat = req.nextUrl.pathname.match(/^\/widget\/([^/]+)\/?$/)?.[1];
  const live = chat ? await widget.liveWidget(chat).catch(() => null) : null;
  const ancestors = live ? widget.frameAncestors(live.allowed_domains) : "'none'";
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64"), dev = process.env.NODE_ENV === "development";
  const csp = [`default-src 'self'`, `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: blob:`, `font-src 'self'`,
    `connect-src 'self'${dev ? " ws:" : ""}`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors ${ancestors}`].join("; ");
  const headers = new Headers(req.headers);
  headers.set("content-security-policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("content-security-policy", csp);
  return res;
}
export const config = { matcher: ["/((?!api|_next/static|_next/image|favicon.ico|widget.js).*)"] };
