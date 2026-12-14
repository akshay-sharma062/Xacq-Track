/**
 * POST /api/app/client-accounts/:id/reactivate
 *
 * Reactivates a suspended user (status = "active").
 * Requires owner/admin role.
 */

import { NextRequest, NextResponse } from "next/server";
import { handleReactivate } from "../route";

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return handleReactivate(request, params.id);
}

export function GET() {
  return NextResponse.json({ error: "method not allowed" }, { status: 405 });
}
