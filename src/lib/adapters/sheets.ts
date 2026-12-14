/**
 * Google Sheets / CSV upload adapter (spec 6 — bulk import, column-mapping driven).
 *
 * The ingest layer (or the manual import screen) sends a payload of the shape:
 *   {
 *     columns: { phone: "Phone", email: "Email", name: "Name", city: "City", ... },
 *     rows: [
 *       { "Phone": "98123 40009", "Email": "neha@example.com", ... },
 *       ...
 *     ]
 *   }
 *
 * Each row becomes one NormalizedInbound. Phone values are normalised to
 * E.164-friendly format (+91…). Status is derived from the mapped "status"
 * column when present. Amount column flows through as monetary value (INR).
 *
 * This adapter has NO signature verification (authenticated upload only).
 */
import { Adapter, NormalizedInbound } from "./types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Strip all non-digit / non-plus chars, remove leading zeros. */
function normaliseE164(raw: string | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/[^\d+]/g, "");
  const cleaned = digits.replace(/^0+/, "");
  return cleaned || null;
}

function parseStatus(raw: string | undefined): NormalizedInbound["status"] {
  if (!raw) return "pending";
  const s = String(raw).trim().toLowerCase();
  if (["paid", "completed", "success", "captured"].includes(s)) return "paid";
  if (["refunded", "refund", "returned"].includes(s)) return "refunded";
  if (["failed", "failure", "fail", "cancelled", "canceled"].includes(s)) return "failed";
  return "pending";
}

// ---------------------------------------------------------------------------
// Sample payload
// ---------------------------------------------------------------------------

const SHEETS_SAMPLE = {
  columns: { phone: "Phone", email: "Email", name: "Name", city: "City", amount: "Amount", status: "Status" },
  rows: [
    { "Phone": "98123 40009", "Email": "neha@example.com", "Name": "Neha", "City": "Bangalore", "Amount": "24999", "Status": "Paid" },
    { "Phone": "87654 32100", "Email": "arjun@example.com", "Name": "Arjun", "City": "Pune", "Amount": "0", "Status": "Pending" },
  ],
};

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export const sheetsAdapter: Adapter = {
  platform: "sheets",
  label: "Google Sheets / CSV import",
  sample: SHEETS_SAMPLE,

  // No signature — authenticated upload path only.
  verify() {
    return false; // signature verification not applicable
  },

  parse(payload: unknown): NormalizedInbound[] {
    const p = payload as any;
    const cols: Record<string, string> = p.columns ?? {};
    const rows: any[] = p.rows ?? [];
    if (!Array.isArray(rows)) return [];

    return rows.map((row, i) => {
      const rawPhone = cols.phone ? row[cols.phone] : undefined;
      const rawEmail = cols.email ? row[cols.email] : undefined;
      const rawName = cols.name ? row[cols.name] : undefined;
      const rawCity = cols.city ? row[cols.city] : undefined;
      const rawAmount = cols.amount ? row[cols.amount] : undefined;
      const rawStatus = cols.status ? row[cols.status] : undefined;

      const phone = normaliseE164(rawPhone);
      const email = rawEmail ? String(rawEmail).trim() : null;
      const name = rawName ? String(rawName).trim() : null;
      const city = rawCity ? String(rawCity).trim() : null;

      const amount = rawAmount != null ? Number(rawAmount) : null;
      const status = parseStatus(rawStatus);
      const type: NormalizedInbound["type"] =
        status === "refunded"
          ? "refund"
          : status === "paid"
            ? "payment_success"
            : "form_submit";

      return {
        platform: "sheets",
        type,
        phone,
        email,
        name,
        city,
        value: Number.isFinite(amount) ? amount : null,
        currency: "INR",
        status,
        gateway: "sheets",
        gatewayTxnId: `import_row_${i}`,
        upstreamId: `sheet_row_${i}`,
        raw: row,
      } satisfies NormalizedInbound;
    });
  },
};
