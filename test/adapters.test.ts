import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import { ADAPTERS, adapterCatalog, adapterFor } from "../src/lib/adapters";
import { cashfreeAdapter, CASHFREE_NESTED_SAMPLE } from "../src/lib/adapters/payments";
import type { NormalizedInbound } from "../src/lib/adapters";

/**
 * Spec rule 8 / tab H: "Every webhook handler gets a saved sample payload and
 * a test that replays it." This file replays every adapter's stored `sample`
 * through `parse()` and asserts the normalised output, so a future payload
 * shape change fails the test instead of silently breaking a client's leads.
 */

function parseSample(platform: keyof typeof ADAPTERS): NormalizedInbound[] {
  return adapterFor(platform).parse(ADAPTERS[platform].sample);
}

describe("adapters — every platform replays its saved sample (spec 8)", () => {
  it("Meta Instant Form -> meta_form_lead with ad ids + identity", () => {
    const [r] = parseSample("meta");
    expect(r?.type).toBe("meta_form_lead");
    expect(r?.adId).toBe("ad_103");
    expect(r?.campaignId).toBe("cam_launch");
    expect(r?.phone).toBe("98 1234 0008"); // raw; ingest normalises
    expect(r?.name).toBe("Rohit Iyer");
    expect(r?.fbc).toBeUndefined(); // no fbclid in this sample
  });

  it("Razorpay -> payment_success, paise->INR, txn id for dedup", () => {
    const [r] = parseSample("razorpay");
    expect(r?.type).toBe("payment_success");
    expect(r?.gateway).toBe("razorpay");
    expect(r?.gatewayTxnId).toBe("pay_Rzp0001");
    expect(r?.value).toBe(24999); // 2499900 paise / 100
    expect(r?.status).toBe("paid");
    expect(r?.phone).toBe("9812340001"); // from notes
  });

  it("Razorpay refund sample event -> refund", () => {
    const rec = adapterFor("razorpay").parse({
      event: "payment.refunded",
      payment: { id: "pay_ref", amount: 499900, currency: "INR", status: "refunded" },
      notes: { phone: "9812340001", email: "a@b.com" },
    })[0];
    expect(rec?.type).toBe("refund");
    expect(rec?.status).toBe("refunded");
  });

  it("Cashfree — saved sample is the FLAT spaced-key form (D-30) -> non-terminal pending", () => {
    const [r] = parseSample("cashfree");
    // The captured "order status" placeholder → pending, NOT a fabricated purchase:
    expect(r?.status).toBe("pending");
    expect(r?.type).toBe("checkout_started"); // non-terminal (no payment row / no CAPI Purchase)
    expect(r?.gateway).toBe("cashfree");
    expect(r?.gatewayTxnId).toBe("5ffc2ea0843051dad102f7b5"); // "Order ID"
    expect(r?.value).toBe(100); // "Final Amount Paid" (prefer over "Product Price"=118)
    expect(r?.currency).toBe("INR"); // "inr" upper-cased
    expect(r?.phone).toBe("1234567890"); // "Phone"
    expect(r?.email).toBe("someone@example.com"); // "Email"
    // Unmapped fields carry in meta so nothing is lost:
    expect(r?.meta?.["Customer ID"]).toBe("5ffc2ea0843051dad102f7b6");
    expect(r?.meta?.Discount).toBe("0");
    // The consumed spaced-key names are NOT in meta:
    expect(r?.meta?.["Order ID"]).toBeUndefined();
  });

  it("Cashfree — the NESTED data envelope still parses (back-compat, D-30)", () => {
    const [r] = cashfreeAdapter.parse(CASHFREE_NESTED_SAMPLE);
    expect(r?.type).toBe("payment_success");
    expect(r?.status).toBe("paid");
    expect(r?.gatewayTxnId).toBe("cf_txn_002");
    expect(r?.value).toBe(4999);
    expect(r?.currency).toBe("INR");
    expect(r?.email).toBe("priya@example.com");
    expect(r?.phone).toBe("9812340002");
    expect(r?.name).toBe("Priya Nair");
    expect(r?.product).toBe("Webinar pass");
    expect(new Date(r?.occurredAt ?? "").toISOString()).toBe("2024-05-03T08:30:00.000Z"); // eventDate +05:30
  });

  it("Cashfree status map (D-30): SUCCESS/PAID->paid, FAILED->failed, REFUNDED->refunded, PENDING + 'order status' + unknown->pending", () => {
    const p = (status: string) =>
      cashfreeAdapter.parse({ "Payment Status": status, "Order ID": "t", "Final Amount Paid": "100" })[0];
    expect(p("SUCCESS").status).toBe("paid");
    expect(p("PAID").status).toBe("paid");
    expect(p("CAPTURED").status).toBe("paid");
    expect(p("FAILED").status).toBe("failed");
    expect(p("FAILURE").status).toBe("failed");
    expect(p("REFUNDED").status).toBe("refunded");
    expect(p("refund").status).toBe("refunded"); // case-insensitive
    expect(p("PENDING").status).toBe("pending");
    expect(p("order status").status).toBe("pending"); // the CashFree test placeholder
    expect(p("some_unknown_state").status).toBe("pending"); // never a fake terminal
    expect(p("FAILED").type).toBe("payment_failed");
    expect(p("REFUNDED").type).toBe("refund");
    expect(p("SUCCESS").type).toBe("payment_success");
    expect(p("PENDING").type).toBe("checkout_started");
  });

  it("Cosmofeed -> payment_success from order.completed", () => {
    const [r] = parseSample("cosmofeed");
    expect(r?.type).toBe("payment_success");
    expect(r?.gateway).toBe("cosmofeed");
    expect(r?.value).toBe(4999);
  });

  it("TagMango -> payment_success on order.completed; type override on order.started", () => {
    const [r] = parseSample("tagmango");
    expect(r?.type).toBe("payment_success");
    expect(r?.gatewayTxnId).toBe("tm_100");
    const started = adapterFor("tagmango").parse({
      event: "order.started",
      order: { id: "tm_100", amount: 9999, email: "s@example.com" },
    })[0];
    expect(started?.type).toBe("checkout_started"); // extractor override wins
  });

  it("FlexiFunnels optin (the REAL flat shape, D-19) -> registered with full identity + UTMs", () => {
    const [r] = parseSample("flexifunnels");
    expect(r?.type).toBe("registered"); // a lead-capture optin, NOT a payment
    expect(r?.status).toBe("pending");
    expect(r?.name).toBe("Priya"); // first_name maps to name
    expect(r?.phone).toBe("+919812340005"); // raw; ingest normalises
    expect(r?.email).toBe("priya.optin@example.com");
    expect(r?.city).toBe("Mumbai");
    // Attribution carry-through (the real optin payload carries all five + fbclid):
    expect(r?.utmSource).toContain("Foremost Leads");
    expect(r?.utmCampaign).toBe("Instagram_Reels");
    expect(r?.utmTerm).toBe("120250090382550032");
    expect(r?.fbclid).toBe("PAZXh0_EXAMPLE_FBCLID_0001");
    // A non-payment: no value / gateway txn (no double-counting, no fake
    // Purchase). `value` is omitted on a registered record (undefined — the
    // ingest writes `rec.value ?? null`), never a fake 0:
    expect(r?.value ?? null).toBeNull();
    expect(r?.gatewayTxnId).toBeUndefined();
    // D-19: the custom form answer + page context carry through in `meta` (no
    // field lost); consumed keys are excluded.
    expect(r?.meta?.["what's_your_current_it"]).toBe("Data Analyst");
    expect(r?.meta?.utm_id).toBe("120250090379420032"); // not a NormalizedInbound property
    expect(r?.meta?.utm_flow).toBeUndefined(); // empty value is dropped
    expect(r?.meta?.phone).toBeUndefined(); // a consumed key is NOT in meta
    // The IST `datetime` parses (10:53:56 am IST = 05:23:56Z):
    expect(new Date(r?.occurredAt ?? "").toISOString()).toBe("2026-11-17T05:23:56.000Z");
  });

  it("FlexiFunnels purchase (tolerant envelope: flat order fields) -> payment_success + txn dedup", () => {
    const r = adapterFor("flexifunnels").parse({
      event: "order.paid",
      order_id: "ff_pay_77",
      amount: 4999,
      customer: { email: "v@example.com", phone: "9812340005", name: "Vikram" },
    })[0];
    expect(r?.type).toBe("payment_success");
    expect(r?.status).toBe("paid");
    expect(r?.value).toBe(4999);
    expect(r?.gatewayTxnId).toBe("ff_pay_77"); // dedup key
    expect(r?.email).toBe("v@example.com");
  });

  it("FlexiFunnels refund -> refund; unrecognised event -> registered (never payment_failed)", () => {
    const ref = adapterFor("flexifunnels").parse({ event: "order.refunded", order_id: "ff_r1", amount: 4999, customer: { email: "v@example.com", phone: "9812340005" } })[0];
    expect(ref?.type).toBe("refund");
    const odd = adapterFor("flexifunnels").parse({ event: "some.unknown.event", email: "x@example.com", phone: "9812340006" })[0];
    expect(odd?.type).toBe("registered"); // the D-19 default: a Flexi form webhook is a registration
    expect(odd?.email).toBe("x@example.com");
  });

  it("Aevent -> webinar_joined with minutes_watched", () => {
    const [r] = parseSample("aevent");
    expect(r?.type).toBe("webinar_joined");
    expect(r?.minutesWatched).toBe(52);
    expect(r?.email).toBe("rakesh@example.com");
  });

  it("Zoom -> webinar_joined (match by email, spec 6)", () => {
    const [r] = parseSample("zoom");
    expect(r?.type).toBe("webinar_joined");
    expect(r?.email).toBe("sara@example.com");
  });

  it("Calendly -> call_booked, phone from the invitee question answer", () => {
    const [r] = parseSample("calendly");
    expect(r?.type).toBe("call_booked");
    expect(r?.phone).toBe("9812340008");
    expect(r?.email).toBe("rohit@example.com");
  });

  it("Pabbly -> WhatsApp inbound becomes whatsapp_replied (spec 6)", () => {
    const [r] = parseSample("pabbly");
    expect(r?.type).toBe("whatsapp_replied");
    expect(r?.phone).toBe("9812340007");
  });

  it("WhatsApp -> direction out = whatsapp_sent", () => {
    const [r] = parseSample("whatsapp");
    expect(r?.type).toBe("whatsapp_sent");
    // "919812340007" -> strip country prefix -> "9812340007"
    expect(r?.phone).toBe("9812340007");
  });

  it("Sheets -> column-mapped import rows (one inbound per row)", () => {
    const rows = parseSample("sheets");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.type).toBe("payment_success"); // Status: Paid
    expect(rows[0]?.value).toBe(24999);
    expect(rows[0]?.phone).toBe("98123 40009"); // raw; ingest normalises
  });

  it("xt.js -> ad_click when an ad id is present", () => {
    const [r] = parseSample("xt");
    expect(r?.type).toBe("ad_click");
    expect(r?.adId).toBe("ad_101");
    expect(r?.visitorId).toBe("v_001");
    expect(r?.fbclid).toBe("fb_abc1");
  });

  it("manual -> passthrough of any event type", () => {
    const [r] = adapterFor("manual").parse({ type: "note_added", note: "x" });
    expect(r?.type).toBe("note_added");
  });

  it("catalog exposes all 15 first-version platforms (incl. D-21 lovable)", () => {
    const platforms = adapterCatalog().map((a) => a.platform).sort();
    expect(platforms).toEqual([
      "aevent", "calendly", "cashfree", "cosmofeed", "flexifunnels",
      "lovable", "manual", "meta", "pabbly", "razorpay", "sheets", "tagmango",
      "whatsapp", "xt", "zoom",
    ]);
  });
});

describe("adapters — signature verification (spec 10: verify before processing)", () => {
  it("Razorpay HMAC-SHA256 accepts a valid signature, rejects a wrong one", () => {
    const secret = "rzp_sec_test";
    const rawBody = JSON.stringify({ event: "payment.captured" });
    const sig = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    const headers = { "x-razorpay-signature": sig, rawBody };
    expect(adapterFor("razorpay").verify!({ event: "payment.captured" }, headers, secret)).toBe(true);
    expect(adapterFor("razorpay").verify!({ event: "payment.captured" }, { "x-razorpay-signature": "deadbeef", rawBody }, secret)).toBe(false);
  });

  it("Razorpay with no secret (dev mode) passes unsigned", () => {
    expect(adapterFor("razorpay").verify!({}, {}, null)).toBe(true);
  });

  it("shared-secret platforms verify the x-webhook-secret header", () => {
    const secret = "whsec_fit_000";
    const ok = { "x-webhook-secret": secret };
    expect(adapterFor("aevent").verify!({}, ok, secret)).toBe(true);
    expect(adapterFor("aevent").verify!({}, { "x-webhook-secret": "wrong" }, secret)).toBe(false);
  });

  // D-30: CashFree tolerant verify — both signature schemes, raw-body HMAC.
  it("Cashfree verify: no-timestamp scheme (hmac(secret, rawBody)) passes", () => {
    const secret = "cf_sig_secret";
    const rawBody = JSON.stringify({ "Order ID": "t1", "Final Amount Paid": "100" });
    const sig = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    // rawBody in headers is REQUIRED (the exact request bytes the route stores):
    expect(cashfreeAdapter.verify!({}, { "cf-signature": sig, rawBody }, secret)).toBe(true);
  });

  it("Cashfree verify: cf-timestamp scheme (hmac(secret, ts:rawBody)) passes", () => {
    const secret = "cf_sig_secret";
    const rawBody = JSON.stringify({ "Order ID": "t2", "Final Amount Paid": "100" });
    const ts = "2026-11-30T00:00:00.000Z";
    const sig = createHmac("sha256", secret).update(`${ts}:${rawBody}`, "utf8").digest("hex");
    expect(cashfreeAdapter.verify!({}, { "cf-signature": sig, "cf-timestamp": ts, rawBody }, secret)).toBe(true);
  });

  it("Cashfree verify: wrong signature fails; both-scheme cross-check", () => {
    const secret = "cf_sig_secret";
    const rawBody = JSON.stringify({ "Order ID": "t3" });
    // A signature computed over the WRONG secret must fail both schemes:
    const badSig = createHmac("sha256", "wrong_secret").update(rawBody, "utf8").digest("hex");
    expect(cashfreeAdapter.verify!({}, { "cf-signature": badSig, rawBody }, secret)).toBe(false);
  });

  it("Cashfree verify: missing cf-signature fails; missing rawBody fails (can't verify w/o exact bytes)", () => {
    const secret = "cf_sig_secret";
    const rawBody = JSON.stringify({ "Order ID": "t4" });
    const sig = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    expect(cashfreeAdapter.verify!({}, { "cf-timestamp": "0" }, secret)).toBe(false); // no cf-signature
    expect(cashfreeAdapter.verify!({}, { "cf-signature": sig }, secret)).toBe(false); // no rawBody
  });

  it("Cashfree verify: no secret returns true (unsigned dev default) without touching rawBody", () => {
    expect(cashfreeAdapter.verify!({}, {}, null)).toBe(true);
    expect(cashfreeAdapter.verify!({}, {}, "")).toBe(true);
  });

  it("Cashfree verify: HMAC is over the RAW body bytes, NOT a re-stringified payload (byte-order trap)", () => {
    const secret = "cf_sig_secret";
    // A body with keys in a deliberate order; the adapter must sign the EXACT
    // headers.rawBody string, never JSON.stringify(parsed).
    const rawBody = '{"b":1,"a":2}'; // note: not alphabetical / not re-stringified
    const sig = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    expect(cashfreeAdapter.verify!({ a: 2, b: 1 }, { "cf-signature": sig, rawBody }, secret)).toBe(true);
  });
});
