"use strict";

/**
 * POST /api/auth/logout
 *
 * Clears the `xacqora_user` cookie and returns { ok: true }.
 */

import { NextResponse } from "next/server";

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set("xacqora_user", "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    expires: new Date(0),
  });
  return res;
}

export function GET() {
  return NextResponse.json({ error: "method not allowed" }, { status: 405 });
}
