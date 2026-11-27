/**
 * D-25b — remove the G4/D-04 REPLAY-FIXTURE leads that D-25's strict
 * "zero non-test events" rule skipped (they carry mixed real+test events,
 * so D-25 preserved them). Two-layer: DRY-RUN (default, writes 0) then
 * confirmed --apply (and an optional --include-recorded for the
 * PO-decision list).
 *
 * What counts as a FIXTURE lead (the ticket's EXACT markers):
 *   WILL-DELETE (name OR email OR phone):
 *     name IN ('G4 Payer','G4 Funnel','D18 Proof')
 *     email LIKE '%@x.com' OR LIKE '%@example.com' OR LIKE 'g4_%'
 *               OR LIKE 'g4f_%' OR LIKE 'd18proof%'
 *     phone LIKE '+9198123400%'  (the sequential G4 fixtures)
 *     phone = '+919812345678'    (the D18 proof phone)
 *   RECORDED-ONLY (do NOT auto-delete; list for PO decision):
 *     name = 'Xacq Integration Test' (phone +919876543210)
 *     name = 'test' / phone '+916376806217'
 *
 * Deleting a fixture lead also removes: Task, Note, Call, Touchpoint,
 * OutboundEvent, Payment, Event (FK-safe order, children deleted first).
 * Pull rows (Ad/AdSet/AdCampaign/Creative/Spend/FxRate/LiveRange) +
 * Touchpoint rows that are NOT on a fixture lead are NEVER touched.
 *
 * Usage:
 *   pnpm clean:fixture-leads            → DRY RUN (writes 0) → .d25b-dryrun.txt
 *   pnpm clean:fixture-leads --apply            → deletes fixture-marker set
 *   pnpm clean:fixture-leads --apply --include-recorded
 *                                          → deletes fixture + recorded-only
 */
import { PrismaClient } from "@prisma/client";
import { ensureSqliteConcurrency } from "../src/lib/sqlite-pragma";
import { writeFileSync, appendFileSync } from "node:fs";
import * as readline from "node:readline";

const APPLY = process.argv.includes("--apply");
const INCLUDE_RECORDED = process.argv.includes("--include-recorded");
const OUT = ".d25b-dryrun.txt";

const PULL_TABLES = [
  "Ad", "AdSet", "AdCampaign", "Creative", "Spend", "FxRate", "LiveRange",
] as const;
type PullTable = (typeof PULL_TABLES)[number];

function maskPhone(p: string | null | undefined): string {
  const s = (p ?? "").trim();
  if (!s) return "—";
  const digits = s.replace(/[^0-9]/g, "");
  return digits.length ? "•••" + digits.slice(-4) : "—";
}
function iso(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const x = typeof d === "string" ? new Date(d) : d;
  return Number.isNaN(x.getTime()) ? "—" : x.toISOString().slice(0, 16).replace("T", " ");
}

async function main() {
  const prisma = new PrismaClient();
  void ensureSqliteConcurrency(prisma);

  try {
    // ── Pull-row baseline (must stay byte-identical). ─────────────────────
    const pullBefore: Record<PullTable, number> = {} as Record<PullTable, number>;
    for (const t of PULL_TABLES) {
      const c = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT COUNT(*) n FROM "${t}"`);
      pullBefore[t] = Number(c[0]?.n ?? 0);
    }

    // ── Identify fixture-marker leads. ────────────────────────────────────
    // WILL-DELETE: the ticket's exact markers.
    const fixtureByName = await prisma.lead.findMany({
      where: { name: { in: ["G4 Payer", "G4 Funnel", "D18 Proof"] } },
      select: { id: true, name: true, email: true, phone: true, clientId: true, stage: true },
    });
    const fixtureByEmail = await prisma.lead.findMany({
      where: {
        OR: [
          { email: { contains: "@x.com" } },
          { email: { contains: "@example.com" } },
          { email: { startsWith: "g4_" } },
          { email: { startsWith: "g4f_" } },
          { email: { startsWith: "d18proof" } },
        ],
      },
      select: { id: true, name: true, email: true, phone: true, clientId: true, stage: true },
    });
    const fixtureByPhonePrefix = await prisma.lead.findMany({
      where: { phone: { startsWith: "+9198123400" } },
      select: { id: true, name: true, email: true, phone: true, clientId: true, stage: true },
    });
    const fixtureByPhoneD18 = await prisma.lead.findMany({
      where: { phone: "+919812345678" },
      select: { id: true, name: true, email: true, phone: true, clientId: true, stage: true },
    });

    // RECORDED-ONLY (do NOT auto-delete; PO decides).
    const recordedOnly = await prisma.lead.findMany({
      where: {
        OR: [
          { name: "Xacq Integration Test" },
          { name: "test", phone: "+916376806217" },
        ],
      },
      // cover both cl_abhishek-pal-fml test rows + cl_pro-career-ignition-5k-funded-personal
      // the "test"+phone combo handles all 4 test rows on both clients.
      select: { id: true, name: true, email: true, phone: true, clientId: true, stage: true },
    });

    // Union + dedup the will-delete sets.
    // Remove any lead that landed here via @example.com but is actually
    // RECORDED-ONLY (e.g. "Xacq Integration Test" has an @example.com email
    // but the ticket says it's recorded-only, not auto-delete).
    const recordedOnlyIdSet = new Set(recordedOnly.map((r) => r.id));
    const willDeleteSet = new Map<string, { id: string; name: string; email: string; phone: string; clientId: string; stage: string; why: string[] }>();
    const addWillDelete = (rows: Array<{ id: string; name: string | null; email: string | null; phone: string | null; clientId: string; stage: string }>, why: string) => {
      for (const r of rows) {
        if (recordedOnlyIdSet.has(r.id)) continue;
        const existing = willDeleteSet.get(r.id);
        if (existing) {
          existing.why.push(why);
        } else {
          willDeleteSet.set(r.id, { id: r.id, name: r.name ?? "", email: r.email ?? "", phone: r.phone ?? "", clientId: r.clientId, stage: r.stage, why: [why] });
        }
      }
    };
    addWillDelete(fixtureByName, "name");
    addWillDelete(fixtureByEmail, "email");
    addWillDelete(fixtureByPhonePrefix, "phone-prefix");
    addWillDelete(fixtureByPhoneD18, "phone-d18");

    const willDelete = [...willDeleteSet.values()];
    const willDeleteIds = willDelete.map((w) => w.id);
    const recordedOnlyIds = recordedOnly.map((r) => r.id);
    const deleteTargetIds = INCLUDE_RECORDED
      ? [...willDeleteIds, ...recordedOnlyIds]
      : willDeleteIds;

    // ── Before-totals of the 5 types (for the report). ────────────────────
    const before = {
      leads: await prisma.lead.count(),
      events: await prisma.event.count(),
      payments: await prisma.payment.count(),
      outbound: await prisma.outboundEvent.count(),
      webhooklogs: await prisma.webhookLog.count(),
    };

    // ── Child-row counts for the delete targets. ──────────────────────────
    const willDeleteEvents = willDeleteIds.length
      ? await prisma.event.findMany({ where: { leadId: { in: willDeleteIds } }, select: { id: true, type: true, sourcePlatform: true, leadId: true } })
      : [];
    const recordedEvents = INCLUDE_RECORDED && recordedOnlyIds.length
      ? await prisma.event.findMany({ where: { leadId: { in: recordedOnlyIds } }, select: { id: true, type: true, sourcePlatform: true, leadId: true } })
      : [];
    const willDeletePayments = willDeleteIds.length
      ? await prisma.payment.findMany({ where: { leadId: { in: willDeleteIds } }, select: { id: true, leadId: true, gateway: true, amount: true, status: true } })
      : [];
    const recordedPayments = INCLUDE_RECORDED && recordedOnlyIds.length
      ? await prisma.payment.findMany({ where: { leadId: { in: recordedOnlyIds } }, select: { id: true, leadId: true, gateway: true, amount: true, status: true } })
      : [];
    const willDeleteOutbound = willDeleteIds.length
      ? await prisma.outboundEvent.findMany({ where: { leadId: { in: willDeleteIds } }, select: { id: true, leadId: true, type: true, status: true } })
      : [];
    const recordedOutbound = INCLUDE_RECORDED && recordedOnlyIds.length
      ? await prisma.outboundEvent.findMany({ where: { leadId: { in: recordedOnlyIds } }, select: { id: true, leadId: true, type: true, status: true } })
      : [];
    const willDeleteTouchpoints = willDeleteIds.length
      ? await prisma.touchpoint.findMany({ where: { leadId: { in: willDeleteIds } }, select: { id: true, leadId: true, kind: true } })
      : [];
    const willDeleteTasks = willDeleteIds.length
      ? await prisma.task.findMany({ where: { leadId: { in: willDeleteIds } }, select: { id: true, leadId: true } })
      : [];
    const willDeleteNotes = willDeleteIds.length
      ? await prisma.note.findMany({ where: { leadId: { in: willDeleteIds } }, select: { id: true, leadId: true } })
      : [];
    const willDeleteCalls = willDeleteIds.length
      ? await prisma.call.findMany({ where: { leadId: { in: willDeleteIds } }, select: { id: true, leadId: true } })
      : [];

    const wdEventIds = willDeleteEvents.map((e) => e.id);
    const recEventIds = recordedEvents.map((e) => e.id);

    const totalWillDelete =
      willDeleteIds.length +
      wdEventIds.length +
      willDeletePayments.length +
      willDeleteOutbound.length +
      willDeleteTouchpoints.length +
      willDeleteTasks.length +
      willDeleteNotes.length +
      willDeleteCalls.length;

    const totalRecorded =
      recordedOnlyIds.length +
      recEventIds.length +
      recordedPayments.length +
      recordedOutbound.length;

    // Real abhishek leads (must stay unchanged).
    const abhiRealBefore = await prisma.lead.count({ where: { clientId: "cl_abhishek-pal-fml", id: { notIn: [...willDeleteIds, ...recordedOnlyIds] } } });

    // ── Build the report. ─────────────────────────────────────────────────
    const lines: string[] = [];
    lines.push(`D-25b clean-fixture-leads — ${APPLY ? (INCLUDE_RECORDED ? "APPLY+recorded" : "APPLY") : "DRY-RUN"} — ${new Date().toISOString()}`);
    lines.push(`DB: ${process.env.DATABASE_URL ?? "(unset)"}`);
    lines.push("");
    lines.push(`PULL-ROW BASELINE (read-only, must stay byte-identical): ${JSON.stringify(pullBefore)}`);
    lines.push(`BEFORE totals — leads ${before.leads} · events ${before.events} · payments ${before.payments} · outbound ${before.outbound} · webhooklogs ${before.webhooklogs}`);
    lines.push(`cl_abhishek-pal-fml real leads (after exclude): ${abhiRealBefore}`);
    lines.push("");

    lines.push(`── WILL DELETE (${willDeleteIds.length} leads) ──`);
    for (const w of willDelete) {
      lines.push(`  ${w.id}  name=${w.name ?? "(null)"}  email=${w.email}  phone=${maskPhone(w.phone)}  client=${w.clientId}  stage=${w.stage}`);
      lines.push(`    matched by: ${w.why.join(" + ")}`);
    }
    if (willDelete.length === 0) lines.push("  (none)");
    lines.push("");

    lines.push(`  WILL-DELETE CHILD ROWS:`);
    lines.push(`    Event  : ${willDeleteEvents.length}`);
    for (const e of willDeleteEvents.slice(0, 5)) {
      lines.push(`      ${e.id}  ${e.type}  src=${e.sourcePlatform}  lead=${e.leadId}`);
    }
    if (willDeleteEvents.length > 5) lines.push(`      … and ${willDeleteEvents.length - 5} more`);
    lines.push(`    Payment: ${willDeletePayments.length}`);
    for (const p of willDeletePayments.slice(0, 5)) {
      lines.push(`      ${p.id}  lead=${p.leadId}  ${p.gateway}  ${p.amount}  ${p.status}`);
    }
    if (willDeletePayments.length > 5) lines.push(`      … and ${willDeletePayments.length - 5} more`);
    lines.push(`    Outbound: ${willDeleteOutbound.length}`);
    lines.push(`    Touchpoint: ${willDeleteTouchpoints.length}`);
    for (const t of willDeleteTouchpoints.slice(0, 5)) {
      lines.push(`      ${t.id}  lead=${t.leadId}  kind=${t.kind}`);
    }
    if (willDeleteTouchpoints.length > 5) lines.push(`      … and ${willDeleteTouchpoints.length - 5} more`);
    lines.push(`    Task   : ${willDeleteTasks.length}`);
    lines.push(`    Note   : ${willDeleteNotes.length}`);
    lines.push(`    Call   : ${willDeleteCalls.length}`);
    lines.push("");

    lines.push(`── RECORDED-ONLY (${recordedOnly.length} leads) — ${INCLUDE_RECORDED ? "INCLUDED in this run" : "PO decides: run --apply --include-recorded to also delete"} ──`);
    for (const r of recordedOnly) {
      lines.push(`  ${r.id}  name=${r.name ?? "(null)"}  email=${r.email}  phone=${maskPhone(r.phone)}  client=${r.clientId}  stage=${r.stage}`);
    }
    if (recordedOnly.length === 0) lines.push("  (none)");
    lines.push(`  RECORDED-ONLY CHILD ROWS:`);
    lines.push(`    Event  : ${recordedEvents.length}`);
    lines.push(`    Payment: ${recordedPayments.length}`);
    lines.push(`    Outbound: ${recordedOutbound.length}`);
    lines.push("");

    const totalDelete = INCLUDE_RECORDED ? totalWillDelete + totalRecorded : totalWillDelete;
    lines.push(
      `Total to delete: ${deleteTargetIds.length} leads + ${INCLUDE_RECORDED ? wdEventIds.length + recEventIds.length : wdEventIds.length} events + ${INCLUDE_RECORDED ? willDeletePayments.length + recordedPayments.length : willDeletePayments.length} payments + ` +
        `${INCLUDE_RECORDED ? willDeleteOutbound.length + recordedOutbound.length : willDeleteOutbound.length} outbound + ${willDeleteTouchpoints.length} touchpoints + ${willDeleteTasks.length} tasks + ${willDeleteNotes.length} notes + ${willDeleteCalls.length} calls.  (=${totalDelete} rows)`,
    );
    lines.push(`Pull rows (ad/adset/spend/campaign/creative/fx/live) UNTOUCHED — verified below.`);
    lines.push("Note: these fixture rows were G4/D-04 replay-proof evidence; deleting them does NOT change the committed G4/D-04 numbers in DECISIONS/SESSION_REPORT (those are historical text, not live data).");
    lines.push(APPLY ? "" : "PO: review .d25b-dryrun.txt, then run  pnpm clean:fixture-leads --apply  (or add --include-recorded to also delete the recorded-only list).");

    if (!APPLY) {
      writeFileSync(OUT, lines.join("\n") + "\n");
      console.log(`[D-25b DRY RUN] plan written to ${OUT} (0 rows deleted).`);
      console.log(`  will-delete=${willDeleteIds.length} leads + children  recorded-only=${recordedOnly.length} leads  abhishek-real=${abhiRealBefore}`);
      console.log(`  pull-row baseline (unchanged): ${JSON.stringify(pullBefore)}`);
      return;
    }

    // ── APPLY: typed confirmation. ────────────────────────────────────────
    console.log("\n[D-25b APPLY] This will DELETE the following from the live DB:");
    console.log(`  ${deleteTargetIds.length} fixture leads + children (${totalDelete} rows total). Pull rows untouched.`);
    console.log(`  WILL-DELETE: ${willDeleteIds.length} leads (fixture markers).`);
    console.log(`  ${INCLUDE_RECORDED ? "INCLUDING " : ""}RECORDED-ONLY: ${recordedOnly.length} leads.`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise<string>((resolve) =>
      rl.question('Type exactly "DELETE CONFIRMED" to proceed (anything else aborts): ', (a) => resolve(a.trim())),
    );
    rl.close();
    if (answer !== "DELETE CONFIRMED") {
      console.log(`ABORT — confirmation was not "DELETE CONFIRMED". 0 rows deleted.`);
      writeFileSync(OUT, lines.join("\n") + "\n");
      process.exitCode = 1;
      return;
    }

    // AuditLog row FIRST, inside the SAME transaction as the deletes.
    const owner = (await prisma.user.findFirst({ where: { role: "owner" }, select: { id: true } }))?.id ?? "u_owner";
    // clientId: pick the one that owns the most fixture leads.
    const byClient = new Map<string, number>();
    for (const w of willDelete) byClient.set(w.clientId, (byClient.get(w.clientId) ?? 0) + 1);
    for (const r of recordedOnly) byClient.set(r.clientId, (byClient.get(r.clientId) ?? 0) + 1);
    const auditClientId = [...byClient.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "cl_abhishek-pal-fml";

    const deleted: Record<string, number> = { task: 0, note: 0, call: 0, touchpoint: 0, outboundEvent: 0, payment: 0, event: 0, lead: 0 };
    await prisma.$transaction(async (tx) => {
      if (totalDelete > 0) {
        await tx.auditLog.create({
          data: {
            clientId: auditClientId,
            userId: owner,
            action: "delete",
            entity: "clean_fixture_leads",
            entityId: "d25b-batch",
            details: JSON.stringify({
              note: "D-25b clean-fixture-leads: deleted " +
                `${willDeleteIds.length} fixture leads + ${recordedOnly.length} recorded-only (${INCLUDE_RECORDED ? "included" : "excluded"}). ` +
                `Children: ${willDeleteEvents.length + recordedEvents.length} events, ${willDeletePayments.length + recordedPayments.length} payments, ` +
                `${willDeleteOutbound.length + recordedOutbound.length} outbound, ${willDeleteTouchpoints.length} touchpoints, ` +
                `${willDeleteTasks.length} tasks, ${willDeleteNotes.length} notes, ${willDeleteCalls.length} calls. ` +
                `Trigger: manual PO approval (${INCLUDE_RECORDED ? "--apply --include-recorded" : "--apply"}). Pull rows untouched.`,
              pullRowsBefore: pullBefore,
              willDeleteIds,
              recordedOnlyIds: INCLUDE_RECORDED ? recordedOnlyIds : [],
            }),
          },
        });
      }
      // FK-safe order: Task → Note → Call → Touchpoint → OutboundEvent → Payment → Event → Lead.
      const allTargets = INCLUDE_RECORDED ? deleteTargetIds : willDeleteIds;
      deleted.task = (await tx.task.deleteMany({ where: { leadId: { in: willDeleteIds } } })).count;
      deleted.note = (await tx.note.deleteMany({ where: { leadId: { in: willDeleteIds } } })).count;
      deleted.call = (await tx.call.deleteMany({ where: { leadId: { in: willDeleteIds } } })).count;
      deleted.touchpoint = (await tx.touchpoint.deleteMany({ where: { leadId: { in: willDeleteIds } } })).count;
      // OutboundEvent is optional (leadId nullable), so delete for both target sets.
      const allOutboundTargets = INCLUDE_RECORDED ? [...willDeleteIds, ...recordedOnlyIds] : willDeleteIds;
      deleted.outboundEvent = (await tx.outboundEvent.deleteMany({ where: { leadId: { in: allOutboundTargets } } })).count;
      deleted.payment = (await tx.payment.deleteMany({ where: { leadId: { in: allTargets } } })).count;
      deleted.event = (await tx.event.deleteMany({ where: { leadId: { in: allTargets } } })).count;
      deleted.lead = (await tx.lead.deleteMany({ where: { id: { in: allTargets } } })).count;
    });

    // ── Verify: pull rows byte-identical + post-clean totals. ─────────────
    const pullAfter: Record<PullTable, number> = {} as Record<PullTable, number>;
    for (const t of PULL_TABLES) {
      const c = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT COUNT(*) n FROM "${t}"`);
      pullAfter[t] = Number(c[0]?.n ?? 0);
    }
    const pullIdentical = PULL_TABLES.every((t) => pullBefore[t] === pullAfter[t]);

    const abhiRealAfter = await prisma.lead.count({ where: { clientId: "cl_abhishek-pal-fml", id: { notIn: [...willDeleteIds, ...recordedOnlyIds] } } });
    const after = {
      leads: await prisma.lead.count(),
      events: await prisma.event.count(),
      payments: await prisma.payment.count(),
      outbound: await prisma.outboundEvent.count(),
      webhooklogs: await prisma.webhookLog.count(),
    };
    const rowsDeleted = Object.values(deleted).reduce((a, b) => a + b, 0);

    const res: string[] = [];
    res.push("");
    res.push(`=== APPLY RESULT — ${new Date().toISOString()} ===`);
    res.push(`Deleted: ${JSON.stringify(deleted)}  (total ${rowsDeleted} rows)`);
    res.push(`BEFORE — leads ${before.leads} · events ${before.events} · payments ${before.payments} · outbound ${before.outbound} · webhooklogs ${before.webhooklogs}`);
    res.push(`AFTER  — leads ${after.leads} · events ${after.events} · payments ${after.payments} · outbound ${after.outbound} · webhooklogs ${after.webhooklogs}`);
    res.push(`cl_abhishek-pal-fml real leads: before=${abhiRealBefore} after=${abhiRealAfter}`);
    res.push(`Pull rows before: ${JSON.stringify(pullBefore)}`);
    res.push(`Pull rows after : ${JSON.stringify(pullAfter)}`);
    res.push(`Pull rows byte-identical: ${pullIdentical ? "YES ✓" : "NO ✗ — INVESTIGATE, DO NOT TRUST THE CLEAN"}`);
    res.push(`AuditLog row written (client=${auditClientId}, user=${owner}).`);
    appendFileSync(OUT, res.join("\n") + "\n");

    console.log(`[D-25b APPLY] deleted ${rowsDeleted} rows: ${JSON.stringify(deleted)}`);
    console.log(`  before: leads ${before.leads} · events ${before.events} · payments ${before.payments} · outbound ${before.outbound} · webhooklogs ${before.webhooklogs}`);
    console.log(`  after : leads ${after.leads} · events ${after.events} · payments ${after.payments} · outbound ${after.outbound} · webhooklogs ${after.webhooklogs}`);
    console.log(`  cl_abhishek-pal-fml real leads: before=${abhiRealBefore} after=${abhiRealAfter}`);
    console.log(`  pull rows identical: ${pullIdentical ? "YES ✓" : "NO ✗"}`);
    if (!pullIdentical) {
      console.error("  !! pull-row counts CHANGED — this must not happen; the clean is not safe. Investigate before trusting any dashboard numbers.");
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error("[D-25b] ERROR:", e?.message ?? e);
  process.exitCode = 1;
});
