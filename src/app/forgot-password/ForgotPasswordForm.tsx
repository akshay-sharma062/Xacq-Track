"use client";

import { useState } from "react";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
        credentials: "include",
      });

      const data = (await res.json()) as { error?: string; ok?: boolean };

      if (!res.ok) {
        setError(data.error || "Something went wrong. Please try again.");
        setLoading(false);
        return;
      }

      // Always show success (prevent account enumeration).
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
          <h1>Check your email</h1>
          <p className="login-sub">
            If an account exists for <strong>{email}</strong>, you will receive a
            password-reset code shortly.
          </p>
        </div>
        <p className="login-footer">
          <a href="/login" className="demo-link">
            Back to sign in
          </a>
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="login-card">
      <div className="login-header">
        <div className="login-logo">X</div>
        <h1>Reset your password</h1>
        <p className="login-sub">
          Enter the email for your account and we will send you a reset code.
        </p>
      </div>

      {error && <div className="login-error">{error}</div>}

      <div className="field">
        <label htmlFor="email">Email</label>
        <input
          id="email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@company.com"
          autoComplete="email"
          required
        />
      </div>

      <button type="submit" className="btn primary login-btn" disabled={loading}>
        {loading ? "Sending code…" : "Send reset code"}
      </button>

      <p className="login-footer">
        <a href="/login" className="demo-link">
          Remember your password? Sign in
        </a>
      </p>
    </form>
  );
}
