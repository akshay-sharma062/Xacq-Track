"use client";

import { useState, useEffect, useCallback } from "react";
import { Topbar } from "@/app/components/Topbar";

interface CreativeRow {
  creative: {
    id: string;
    type: string;
    thumbnailUrl: string | null;
    url: string | null;
    videoUrl: string | null;
    videoId: string | null;
    headline: string | null;
    primaryText: string | null;
    ctaType: string | null;
    lastPulledAt: string | null;
  } | null;
  adMetaId: string;
  adName: string;
  adStatus: string;
  adDestinationUrl: string | null;
  campaignName: string | null;
  adSetName: string | null;
  adAccountMetaId: string | null;
  adAccountName: string | null;
  currency: string | null;
  spend: {
    day: string;
    spend: number;
    impressions: number;
    reach: number;
    clicks: number;
    linkClicks: number;
    thruPlays: number;
  } | null;
}

interface Campaign {
  metaId: string;
  name: string;
}

interface ClientOption {
  id: string;
  name: string;
}

interface AdAccountOption {
  id: string;
  metaId: string;
  name: string;
  currency: string;
}

interface ApiResponse {
  creatives: CreativeRow[];
  campaigns: Campaign[];
  clients: ClientOption[];
  adAccounts: AdAccountOption[];
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function fmt(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(Math.round(n));
}

function fmtMoney(n: number | null | undefined, currency?: string | null): string {
  if (n == null) return "₹—";
  const sym = (currency ?? "INR") === "INR" ? "₹" : "$";
  return sym + fmt(n);
}

export default function AdCreativesPage() {
  const [data, setData] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [clientFilter, setClientFilter] = useState("");
  const [adAccountFilter, setAdAccountFilter] = useState("");
  const [campaignFilter, setCampaignFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [lightbox, setLightbox] = useState<CreativeRow | null>(null);

  const fetchCreatives = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (clientFilter) params.set("clientId", clientFilter);
      if (adAccountFilter) params.set("adAccountId", adAccountFilter);
      const res = await fetch(`/api/app/creatives?${params}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`API ${res.status}: ${text.slice(0, 200)}`);
      }
      const json: ApiResponse = await res.json();
      setData(json);
    } catch (e) {
      console.error("Failed to load creatives:", e);
    } finally {
      setLoading(false);
    }
  }, [clientFilter, adAccountFilter]);

  useEffect(() => {
    fetchCreatives();
  }, [fetchCreatives]);

  const filtered = data?.creatives.filter((row) => {
    if (campaignFilter && row.campaignName !== campaignFilter) return false;
    if (typeFilter && row.creative?.type !== typeFilter) return false;
    // Ad-account view filter: match on the row's ad account meta id.
    if (adAccountFilter && row.adAccountMetaId !== adAccountFilter) return false;
    return true;
  }) || [];

  const totalSpend = filtered.reduce((s, r) => s + (r.spend?.spend ?? 0), 0);
  const totalImpressions = filtered.reduce((s, r) => s + (r.spend?.impressions ?? 0), 0);
  const totalClicks = filtered.reduce((s, r) => s + (r.spend?.clicks ?? 0), 0);

  // Close the popup on Escape
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  const lb = lightbox?.creative ?? null;

  return (
    <div className="page-body">
      <Topbar title="Ad creatives" crumb="Meta ad creatives" />

      <div className="page-main">
        <div style={{ marginBottom: 24 }}>
          <p style={{ color: "#9aa3b2", marginTop: 4 }}>
            All ad creatives from Meta — organized campaign-wise with performance metrics
          </p>
        </div>

        {/* Filters */}
        <div className="toolbar">
          {/* Client filter: only shown when this user can see more than one
              client. A client portal login is scoped to a single client, so
              the selector is hidden for them (nothing to switch between). */}
          {data && data.clients.length > 1 && (
            <div className="toolbar-group">
              <label className="toolbar-label">Client</label>
              <select
                className="toolbar-select"
                value={clientFilter}
                onChange={(e) => { setClientFilter(e.target.value); setAdAccountFilter(""); setCampaignFilter(""); setLightbox(null); }}
              >
                <option value="">All clients</option>
                {data?.clients.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          )}

          {/* Ad Account filter: narrow creatives to one specific ad account.
              Shown when the user's visible scope contains at least one ad
              account (owner/admin always; a client login sees just theirs). */}
          {data && data.adAccounts.length > 0 && (
            <div className="toolbar-group">
              <label className="toolbar-label">Ad Account</label>
              <select
                className="toolbar-select"
                value={adAccountFilter}
                onChange={(e) => setAdAccountFilter(e.target.value)}
              >
                <option value="">All ad accounts</option>
                {data.adAccounts.map((a) => (
                  <option key={a.id} value={a.metaId}>{a.name} ({a.currency})</option>
                ))}
              </select>
            </div>
          )}

          <div className="toolbar-group">
            <label className="toolbar-label">Creative Type</label>
            <select
              className="toolbar-select"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
            >
              <option value="">All types</option>
              <option value="IMAGE">Image</option>
              <option value="VIDEO">Video</option>
              <option value="CAROUSEL">Carousel</option>
            </select>
          </div>

          <div className="toolbar-spacer" />

          <div className="toolbar-group" style={{ display: "flex", gap: 16, alignItems: "center", paddingTop: 16 }}>
            <div><strong>{fmtMoney(totalSpend)}</strong> <span style={{ color: "#9aa3b2" }}>spend</span></div>
            <div><strong>{fmt(totalImpressions)}</strong> <span style={{ color: "#9aa3b2" }}>impressions</span></div>
            <div><strong>{fmt(totalClicks)}</strong> <span style={{ color: "#9aa3b2" }}>clicks</span></div>
            <div><strong>{filtered.length}</strong> <span style={{ color: "#9aa3b2" }}>creatives</span></div>
          </div>
        </div>

        {/* Creative Grid */}
        {loading ? (
          <div style={{ textAlign: "center", padding: 60, color: "#9aa3b2" }}>Loading creatives...</div>
        ) : filtered.length === 0 ? (
          <div style={{ textAlign: "center", padding: 60, color: "#9aa3b2" }}>
            No creatives found. Run a Meta pull to fetch ad creative data.
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 16 }}>
            {filtered.map((row, i) => (
              <div key={i} style={{
                background: "#1a1d24",
                borderRadius: 12,
                border: "1px solid #252a33",
                overflow: "hidden",
              }}>
                {/* Creative Media */}
                <div style={{
                  height: 180,
                  background: "#0d0f13",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  position: "relative",
                }}>
                  {row.creative?.type === "VIDEO" && row.creative.videoUrl ? (
                    /* direct .mp4 URL when available — poster opens the popup */
                    <div
                      style={{ position: "relative", width: "100%", height: "100%", cursor: "pointer" }}
                      onClick={() => setLightbox(row)}
                    >
                      <img
                        src={row.creative.thumbnailUrl ?? undefined}
                        alt={row.creative.headline ?? "creative"}
                        style={{ width: "100%", height: 180, objectFit: "cover", display: row.creative.thumbnailUrl ? "block" : "none" }}
                      />
                      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.15)" }}>
                        <div style={{
                          background: "rgba(0,0,0,0.6)",
                          borderRadius: "50%",
                          width: 44, height: 44,
                          display: "flex", alignItems: "center", justifyContent: "center",
                        }}>
                          <svg width="20" height="20" viewBox="0 0 24 24" fill="white">
                            <path d="M8 5v14l11-7z" />
                          </svg>
                        </div>
                      </div>
                    </div>
                  ) : row.creative?.thumbnailUrl ? (
                    <div
                      style={{ position: "relative", width: "100%", height: "100%", cursor: "pointer" }}
                      onClick={() => setLightbox(row)}
                    >
                      <img
                        src={row.creative.thumbnailUrl}
                        alt={row.creative.headline ?? "creative"}
                        style={{ width: "100%", height: 180, objectFit: "cover" }}
                      />
                      {row.creative?.type === "VIDEO" && row.creative.videoId ? (
                        /* video with FB embed id — play button invites the popup */
                        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.15)" }}>
                          <div style={{
                            background: "rgba(0,0,0,0.6)",
                            borderRadius: "50%",
                            width: 44, height: 44,
                            display: "flex", alignItems: "center", justifyContent: "center",
                          }}>
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="white">
                              <path d="M8 5v14l11-7z" />
                            </svg>
                          </div>
                        </div>
                      ) : (
                        /* zoom hint for images */
                        <div style={{
                          position: "absolute", bottom: 8, right: 8,
                          background: "rgba(0,0,0,0.6)", borderRadius: "50%",
                          width: 30, height: 30,
                          display: "flex", alignItems: "center", justifyContent: "center",
                        }}>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2">
                            <circle cx="11" cy="11" r="7" />
                            <path d="M21 21l-4.35-4.35M11 8v6M8 11h6" />
                          </svg>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={{ color: "#555", textAlign: "center", padding: 16 }}>
                      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" style={{ marginBottom: 8 }}>
                        <rect x="3" y="3" width="18" height="18" rx="2" />
                        <circle cx="8.5" cy="8.5" r="1.5" />
                        <path d="M21 15l-5-5L5 21" />
                      </svg>
                      <div style={{ fontSize: 11 }}>{row.creative?.type ?? "No creative media"}</div>
                    </div>
                  )}

                  {/* Type badge */}
                  {row.creative?.type && (
                    <span style={{
                      position: "absolute", top: 8, left: 8,
                      background: "rgba(0,0,0,0.6)",
                      color: "#fff",
                      fontSize: 10,
                      fontWeight: 600,
                      padding: "2px 8px",
                      borderRadius: 4,
                      textTransform: "uppercase",
                    }}>
                      {row.creative.type}
                    </span>
                  )}
                </div>

                {/* Details */}
                <div style={{ padding: 12 }}>
                  {/* Campaign + AdSet */}
                  <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 4 }}>
                    {row.campaignName && <span>{row.campaignName}</span>}
                    {row.adSetName && <span> / {row.adSetName}</span>}
                  </div>

                  {/* Ad Name */}
                  <div style={{ fontSize: 13, fontWeight: 600, color: "#e5e7eb", marginBottom: 6, lineHeight: 1.3 }}>
                    {row.adName}
                  </div>

                  {/* Headline / Primary Text */}
                  {row.creative?.headline && (
                    <div style={{ fontSize: 12, color: "#d1d5db", marginBottom: 4, fontStyle: "italic" }}>
                      "{row.creative.headline}"
                    </div>
                  )}
                  {row.creative?.primaryText && (
                    <div style={{ fontSize: 12, color: "#9ca3af", marginBottom: 8, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                      {row.creative.primaryText}
                    </div>
                  )}

                  {/* CTA */}
                  {row.creative?.ctaType && (
                    <div style={{ marginBottom: 8 }}>
                      <span style={{
                        background: "#1e3a5f",
                        color: "#60a5fa",
                        fontSize: 10,
                        padding: "2px 6px",
                        borderRadius: 3,
                      }}>
                        {row.creative.ctaType.replace(/_/g, " ")}
                      </span>
                    </div>
                  )}

                  {/* Metrics */}
                  <div style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr 1fr",
                    gap: 4,
                    padding: "8px 0",
                    borderTop: "1px solid #252a33",
                    marginTop: 8,
                  }}>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: "#fbbf24" }}>{fmtMoney(row.spend?.spend, row.currency)}</div>
                      <div style={{ fontSize: 10, color: "#6b7280" }}>Spend</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: "#60a5fa" }}>{fmt(row.spend?.impressions)}</div>
                      <div style={{ fontSize: 10, color: "#6b7280" }}>Impressions</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: "#34d399" }}>{fmt(row.spend?.reach)}</div>
                      <div style={{ fontSize: 10, color: "#6b7280" }}>Reach</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: "#a78bfa" }}>{fmt(row.spend?.clicks)}</div>
                      <div style={{ fontSize: 10, color: "#6b7280" }}>Clicks</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: "#f472b6" }}>{fmt(row.spend?.linkClicks)}</div>
                      <div style={{ fontSize: 10, color: "#6b7280" }}>Link Clicks</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: "#fb923c" }}>{fmt(row.spend?.thruPlays)}</div>
                      <div style={{ fontSize: 10, color: "#6b7280" }}>Thru-Plays</div>
                    </div>
                  </div>

                  {/* Footer */}
                  <div style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    borderTop: "1px solid #252a33",
                    paddingTop: 8,
                    marginTop: 8,
                    fontSize: 10,
                    color: "#6b7280",
                  }}>
                    <span>{row.adAccountName}</span>
                    <span>{row.spend ? `Updated: ${fmtDate(row.spend.day)}` : "No spend data"}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Lightbox popup — click any card image/video to open */}
      {lightbox && lb && (
        <div
          style={{
            position: "fixed", inset: 0, zIndex: 1000,
            background: "rgba(0,0,0,0.85)",
            display: "flex", flexDirection: "column",
            alignItems: "center", justifyContent: "center",
            padding: 24,
          }}
          onClick={() => setLightbox(null)}
        >
          {/* Close button */}
          <button
            style={{
              position: "absolute", top: 16, right: 16,
              background: "rgba(255,255,255,0.1)", border: "none",
              color: "#fff", width: 40, height: 40, borderRadius: "50%",
              fontSize: 20, cursor: "pointer",
              display: "flex", alignItems: "center", justifyContent: "center",
            }}
            onClick={(e) => { e.stopPropagation(); setLightbox(null); }}
            aria-label="Close"
          >
            ×
          </button>

          {/* Media */}
          <div
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              /* 9:16 (Reels) tall phone-portrait stage for video; height capped ~70vh */
              width: lb.type === "VIDEO" ? "min(400px, 38vh)" : undefined,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {lb.type === "VIDEO" && lb.videoId ? (
              <iframe
                src={`https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(`https://www.facebook.com/watch?v=${lb.videoId}`)}&show_text=false&autoplay=true&width=400`}
                style={{ width: "100%", aspectRatio: "9 / 16", border: "none", borderRadius: 8, background: "#0d0f13" }}
                title="Video preview"
                allow="autoplay; encrypted-media"
              />
            ) : lb.type === "VIDEO" && lb.videoUrl ? (
              <video
                src={lb.videoUrl}
                controls
                autoPlay
                style={{ width: "100%", maxHeight: "72vh", borderRadius: 8, background: "#0d0f13" }}
              />
            ) : lb.thumbnailUrl ? (
              <img
                src={lb.thumbnailUrl}
                alt={lb.headline ?? "creative"}
                style={{ maxWidth: "86vw", maxHeight: "72vh", objectFit: "contain", borderRadius: 8 }}
              />
            ) : (
              <div style={{ color: "#9aa3b2", padding: 40, fontSize: 14 }}>No media available</div>
            )}
          </div>

          {/* Caption */}
          <div
            style={{
              marginTop: 14, color: "#e5e7eb", fontSize: 13, textAlign: "center",
              maxWidth: "86vw", display: "flex", flexDirection: "column", gap: 4,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontWeight: 600, fontSize: 14 }}>{lightbox.adName}</div>
            <div style={{ color: "#9aa3b2", fontSize: 12 }}>
              {[lightbox.campaignName, lightbox.adSetName, lightbox.adAccountName].filter(Boolean).join(" / ")}
            </div>
            {lb.headline && <div style={{ color: "#d1d5db", fontStyle: "italic", fontSize: 12 }}>“{lb.headline}”</div>}
            <div style={{ color: "#6b7280", fontSize: 11, marginTop: 6 }}>
              {lb.type} · {fmtMoney(lightbox.spend?.spend, lightbox.currency)} spend ·{" "}
              {fmt(lightbox.spend?.impressions)} impressions · {fmt(lightbox.spend?.clicks)} clicks
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
