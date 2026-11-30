import { NextRequest, NextResponse } from "next/server";

/**
 * D-29 — PUBLIC ingress allowlist.
 *
 * These paths are hit by EXTERNAL providers / third-party pages / browser
 * scripts (not by our logged-in users), so they must be reachable WITHOUT an
 * auth cookie — otherwise every provider webhook + the tracking scripts get a
 * 307 → /login and no events ever land. The per-route security (webhook
 * signature / shared-secret verification, ingest token, rate-limit) is
 * enforced INSIDE each route, so opening the path here does NOT weaken it.
 *
 *   - EXACT: the public pages + served JS files (no sub-paths to worry about).
 *   - PREFIX: the public ingress API families. NOTE: we never allow a bare
 *     "/` here — "/" would match every path and silently open the whole app.
 *     Only the specific API families below are public.
 */
const PUBLIC_EXACT = [
  "/login", // login page
  "/xt.js", // landing-page tracking script (public/xt.js)
  "/tracker.js", // device-tracker script (public/tracker.js)
  "/_next/static",
  "/_next/image",
  "/_next/data",
];
const PUBLIC_PREFIX = [
  "/api/auth", // login/logout (login must be reachable)
  "/api/webhooks", // ALL external-provider webhooks (cashfree/flexi/lovable/…)
  "/api/ingest", // xt.js cross-origin POST
  "/api/tracker/ingest", // device-tracker POST
];

function isPublicPathname(pathname: string): boolean {
  if (PUBLIC_EXACT.includes(pathname)) return true;
  for (const p of PUBLIC_PREFIX) if (pathname.startsWith(p)) return true;
  return false;
}

export function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Public ingress (auth APIs, provider webhooks, ingest, tracking scripts).
  if (isPublicPathname(pathname)) {
    // The login page additionally flags the root layout to skip the app shell.
    if (pathname === "/login") {
      const res = NextResponse.next();
      res.headers.set("x-login-page", "1");
      return res;
    }
    return NextResponse.next();
  }

  // Protected app route: require a session cookie.
  const cookie = request.cookies.get("xacqora_user");
  if (cookie?.value) {
    return NextResponse.next();
  }

  // DEMO_USER fallback (dev only — in production this env var is absent).
  const demoEmail = process.env.DEMO_USER;
  if (demoEmail) {
    return NextResponse.next();
  }

  // No session → redirect to /login.
  const loginUrl = new URL("/login", request.url);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  // Static assets + favicon are served by Next and never need the auth gate.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|xt.js|tracker.js).*)"],
};
