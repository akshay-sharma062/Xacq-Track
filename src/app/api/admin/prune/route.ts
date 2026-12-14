/**
 * POST /api/admin/prune — lead privacy deletion (right-to-be-forgotten).
 *
 * Body:
 *   { "clientId": "...", "search": "phone_or_email", "reason": "..." }
 *
 * Soft-deletes (sets deletedAt) the matching lead and nulls PII fields
 * (phone, email, name) so the lead record is preserved for financial
 * integrity but personal identity is removed.
 *
 * Auth: owner or admin only.
 */
import { NextRequest, NextResponse } from "next/server";
import { gate, resolveClient } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { auditAction } from "@/lib/security";
import { normalisePhone, normaliseEmail } from "@/lib/identity";

export async function POST(req: NextRequest) {
  const g = await gate("delete_lead");
  if ("error" in g) {
    return NextResponse.json({ error: g.error }, { status: g.status });
  }
  const session = g.session;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const requestedClient = typeof body.clientId === "string" ? body.clientId.trim() : "";
  const clientId = await resolveClient(session, requestedClient || undefined);
  if (!clientId) {
    return NextResponse.json({ error: "no client resolved" }, { status: 400 });
  }

  const search = typeof body.search === "string" ? body.search.trim() : "";
  if (!search) {
    return NextResponse.json({ error: "'search' (phone or email) is required" }, { status: 400 });
  }

  const reason = typeof body.reason === "string" ? body.reason.trim() : "privacy request";

  // Normalise the search value and find matching leads
  const normalisedPhone = normalisePhone(search);
  const normalisedEmail = normaliseEmail(search);

  const matchCondition: Record<string, unknown> = {
    clientId,
    deletedAt: null,
    OR: [
      normalisedPhone ? { phoneNormalized: normalisedPhone } : {},
      normalisedEmail ? { emailNormalized: normalisedEmail } : {},
    ].filter((c) => Object.keys(c).length > 0),
  };

  if (matchCondition.OR.length === 0) {
    return NextResponse.json({ error: "search must be a valid phone or email" }, { status: 400 });
  }

  const matchingLeads = await prisma.lead.findMany({
    where: matchCondition,
    select: { id: true, phone: true, email: true, name: true },
  });

  if (matchingLeads.length === 0) {
    return NextResponse.json({ error: "no matching lead found" }, { status: 404 });
  }

  // Soft-delete and scrub PII
  const now = new Date();
  const prunedIds: string[] = [];
  for (const lead of matchingLeads) {
    await prisma.lead.update({
      where: { id: lead.id },
      data: {
        deletedAt: now,
        phone: "[REDACTED]",
        phoneNormalized: "",
        email: "[REDACTED]",
        emailNormalized: "",
        name: "[REDACTED]",
        city: null,
        sourceUnknown: true,
      },
    });
    prunedIds.push(lead.id);
  }

  await auditAction(session, clientId, "delete_lead", "privacy_deletion", undefined, {
    reason,
    prunedCount: prunedIds.length,
    leadIds: prunedIds,
    search,
  });

  return NextResponse.json({
    ok: true,
    prunedCount: prunedIds.length,
    leadIds: prunedIds,
    reason,
  });
}
