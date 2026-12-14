/**
 * Transactional email module — forgot-password, welcome, password-reset.
 *
 * Providers (resolved in priority order):
 *   1. Resend       — selected when RESEND_API_KEY is set (default provider).
 *   2. AWS SES      — selected when AWS_SES_* env vars are set.
 *   3. Mock/console  — NODE_ENV=development with no API key; logs to stdout.
 *
 * All templates render as simple HTML with the code/link prominently displayed.
 */

// ---------------------------------------------------------------------------
// Resend provider
// ---------------------------------------------------------------------------

async function sendResend(to: string, subject: string, html: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return; // caller should fall back to mock

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      from: process.env.RESEND_FROM || "Xacqora Track <noreply@xacqora.com>",
      to,
      subject,
      html,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Resend error ${res.status}: ${text}`);
  }
}

// ---------------------------------------------------------------------------
// AWS SES provider
// ---------------------------------------------------------------------------

async function sendSes(to: string, subject: string, html: string): Promise<void> {
  const region = process.env.AWS_SES_REGION;
  const accessKey = process.env.AWS_SES_ACCESS_KEY;
  const secretKey = process.env.AWS_SES_SECRET_KEY;
  if (!region || !accessKey || !secretKey) return; // caller should fall back

  // Lazy-load @aws-sdk/client-ses so the module does not crash at import
  // time when the package is not installed (dev environments).
  let SES: typeof import("@aws-sdk/client-ses").SendEmailCommand["constructor"];
  let SendEmailCommand: any;
  try {
    const sesMod = await import("@aws-sdk/client-ses");
    SES = sesMod.SESClient;
    SendEmailCommand = sesMod.SendEmailCommand;
  } catch {
    throw new Error("AWS SES selected but @aws-sdk/client-ses is not installed");
  }

  const from = process.env.AWS_SES_FROM || "noreply@xacqora.com";
  const ses = new SES({ region, credentials: { accessKeyId: accessKey, secretAccessKey: secretKey } });

  const cmd = new (SendEmailCommand as any)({
    Source: from,
    Destination: { ToAddresses: [to] },
    Message: {
      Subject: { Data: subject, Charset: "UTF-8" },
      Body: { Html: { Data: html, Charset: "UTF-8" } },
    },
  });

  const result = await ses.send(cmd);
  if (result.$metadata?.httpStatusCode !== 200) {
    throw new Error(`SES error ${result.$metadata?.httpStatusCode}`);
  }
}

// ---------------------------------------------------------------------------
// Mock / console fallback
// ---------------------------------------------------------------------------

function mockSend(label: string, to: string, subject: string, body: string): void {
  console.log(`[MAIL:${label}] to=${to} | subject=${subject}`);
  console.log(body);
}

// ---------------------------------------------------------------------------
// Provider selector
// ---------------------------------------------------------------------------

type MailProvider = "resend" | "ses";

function selectProvider(): MailProvider {
  if (process.env.RESEND_API_KEY) return "resend";
  if (process.env.AWS_SES_REGION && process.env.AWS_SES_ACCESS_KEY && process.env.AWS_SES_SECRET_KEY) return "ses";
  return "resend"; // will hit the guard in the provider function and fall back
}

async function sendMail(
  to: string,
  subject: string,
  html: string,
  provider: MailProvider = selectProvider(),
): Promise<void> {
  try {
    switch (provider) {
      case "resend":
        await sendResend(to, subject, html);
        if (process.env.RESEND_API_KEY) return;
        break;
      case "ses":
        await sendSes(to, subject, html);
        return;
    }
  } catch (err) {
    console.error(`[MAIL] ${provider} failed, falling back to console:`, err);
  }

  // Fallback: log to console (dev mode, or real provider failure).
  mockSend("MOCK", to, subject, html);
}

// ---------------------------------------------------------------------------
// HTML templates (plain, no framework dependency)
// ---------------------------------------------------------------------------

function wrapHtml(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  body { font-family: Arial, sans-serif; background: #f5f5f5; margin: 0; padding: 0; }
  .card { max-width: 480px; margin: 40px auto; background: #fff; border-radius: 8px;
          box-shadow: 0 2px 8px rgba(0,0,0,.08); padding: 32px; }
  .logo { font-size: 20px; font-weight: bold; color: #1a1a2e; margin-bottom: 20px; }
  .promo { font-size: 28px; font-weight: bold; color: #e94560; text-align: center;
           padding: 16px; background: #fff0f3; border-radius: 6px; letter-spacing: 4px; }
  .link { display: block; text-align: center; margin: 20px 0; }
  .link a { background: #1a1a2e; color: #fff; padding: 12px 28px; border-radius: 6px;
            text-decoration: none; font-weight: bold; }
  .foot { font-size: 12px; color: #888; text-align: center; margin-top: 24px; }
</style>
</head>
<body>
  <div class="card">
    <div class="logo">Xacqora Track</div>
    ${body}
    <div class="foot">&copy; Xacqora Track &mdash; Foremost Leads</div>
  </div>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Send an OTP code for the forgot-password flow.
 */
export async function sendOtpEmail(to: string, code: string): Promise<void> {
  const body = `<p>Use the following one-time password to reset your account password:</p>
<div class="promo">${code}</div>
<p style="text-align:center;color:#666;">This code expires in 5 minutes.</p>`;

  await sendMail(to, "Your Xacqora Track password reset code", wrapHtml("Password Reset", body));
}

/**
 * Welcome email sent to a newly created user.
 */
export async function sendWelcomeEmail(to: string, name: string): Promise<void> {
  const body = `<p>Hi ${escapeHtml(name)},</p>
<p>Welcome to <strong>Xacqora Track</strong> — your lead &amp; ad-attribution dashboard.</p>
<p>You can now sign in at the platform using your email address.</p>
<p>If you have any questions, reach out to your team admin.</p>`;

  await sendMail(to, "Welcome to Xacqora Track", wrapHtml("Welcome", body));
}

/**
 * Password-reset confirmation with the reset link.
 */
export async function sendPasswordResetEmail(to: string, resetLink: string): Promise<void> {
  const body = `<p>Click the button below to set a new password for your account:</p>
<div class="link"><a href="${escapeHtml(resetLink)}">Reset Password</a></div>
<p style="text-align:center;color:#666;">If the button doesn't work, copy this URL into your browser:<br>
<small>${escapeHtml(resetLink)}</small></p>
<p style="text-align:center;color:#666;">This link expires in 1 hour.</p>`;

  await sendMail(to, "Reset your Xacqora Track password", wrapHtml("Password Reset", body));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
