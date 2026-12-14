/**
 * POST /api/app/client-accounts/:id/reset
 *
 * Resets a user's password and reactivates their account.
 * Requires owner/admin role.
 */

import { NextRequest, NextResponse } from "next/server";
import { handleReset } from "../route";

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return handleReset(request, params.id);
}

export function GET() {
  return NextResponse.json({ error: "method not allowed" }, { status: 405 });
}
