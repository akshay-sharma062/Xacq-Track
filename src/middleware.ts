import { NextRequest, NextResponse } from "next/server";

const PUBLIC_PATHS = new Set(["/login"]);

export function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Allow auth API routes without a session (login needs to be reachable).
  if (pathname.startsWith("/api/auth/")) {
    return NextResponse.next();
  }

  // Allow the login page without a session — flag the layout to skip the app shell.
  if (PUBLIC_PATHS.has(pathname)) {
    const res = NextResponse.next();
    res.headers.set("x-login-page", "1");
    return res;
  }

  // Check for session cookie.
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
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
