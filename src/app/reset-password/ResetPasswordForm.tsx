"use client";

import { useState } from "react";

export function ResetPasswordForm({ token }: { token: string }) {
  const [code, setCode] = useState(token || "");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (newPassword.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirm) {
      setError("Passwords do not match.");
      return;
    }

    setLoading(true);

    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: code, newPassword }),
        credentials: "include",
      });

      const data = (await res.json()) as { error?: string; ok?: boolean };

      if (!res.ok) {
        setError(data.error || "Something went wrong. Please try again.");
        setLoading(false);
        return;
      }

      setSuccess(true);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  if (success) {
    return (
      <div className="login-card">
        <div className="login-header">
          <div className="login-logo">X</div>
          <h1>Password updated</h1>
          <p className="login-sub">
            Your password has been changed. You can now sign in.
          </p>
        </div>
        <p className="login-footer">
          <a href="/login" className="demo-link">
            Sign in
          </a>
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="login-card">
      <div className="login-header">
        <div className="login-logo">X</div>
        <h1>Set a new password</h1>
        <p className="login-sub">Enter the code from your email and choose a new password.</p>
      </div>

      {error && <div className="login-error">{error}</div>}

      <div className="field">
        <label htmlFor="code">Reset code</label>
        <input
          id="code"
          type="text"
          inputMode="numeric"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          placeholder="000000"
          autoComplete="one-time-code"
          required
        />
      </div>

      <div className="field">
        <label htmlFor="newPassword">New password</label>
        <input
          id="newPassword"
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="Min 8 characters"
          autoComplete="new-password"
          required
        />
      </div>

      <div className="field">
        <label htmlFor="confirm">Confirm password</label>
        <input
          id="confirm"
          type="password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="Re-enter your password"
          autoComplete="new-password"
          required
        />
      </div>

      <button type="submit" className="btn primary login-btn" disabled={loading}>
        {loading ? "Updating…" : "Update password"}
      </button>

      <p className="login-footer">
        <a href="/forgot-password" className="demo-link">
          Didn&apos;t receive a code? Resend
        </a>
      </p>
    </form>
  );
}
