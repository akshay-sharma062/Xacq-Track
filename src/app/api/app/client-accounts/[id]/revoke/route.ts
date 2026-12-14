/**
 * POST /api/app/client-accounts/:id/revoke
 *
 * Suspends a user (status = "suspended").
 * Requires owner/admin role.
 */

import { NextRequest, NextResponse } from "next/server";
import { handleRevoke } from "../route";

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return handleRevoke(request, params.id);
}

export function GET() {
  return NextResponse.json({ error: "method not allowed" }, { status: 405 });
}
