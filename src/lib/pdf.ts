/**
 * Minimal PDF 1.4 writer — pure string/hex manipulation, zero dependencies.
 *
 * Supports:
 *  - US Letter page size (612×792 pt)
 *  - Helvetica family fonts (5 sizes)
 *  - Simple text flow with x/y positioning
 *  - Horizontal rules (1-pt black lines)
 *  - Page breaks
 *  - UTF-16BE text encoding for Unicode characters
 */

// ── Types ────────────────────────────────────────────────────────────────────

export interface WeeklySummaryData {
  clientName: string;
  period: { from: Date; to: Date };
  leads: { total: number; new: number; converted: number };
  revenue: { total: number; currency: string };
  adSpend: { total: number; currency: string };
  topCampaigns: { name: string; spend: number; leads: number }[];
  attribution: { firstTouch: number; lastTouch: number; adSet: number };
}

interface PageData {
  content: string;
  y: number;
  lineHeight: number;
}

// ── Constants ────────────────────────────────────────────────────────────────

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 54; // 0.75 in
const CONTENT_W = PAGE_W - MARGIN * 2; // 504 pt

const FONT_SIZES = {
  title: 18,
  heading: 13,
  body: 10,
  small: 9,
  tableHead: 10,
};

const LINE_HEIGHTS: Record<keyof typeof FONT_SIZES, number> = {
  title: 24,
  heading: 16,
  body: 14,
  small: 12,
  tableHead: 14,
};

const COLORS = {
  primary: "0.11 0.29 0.35", // dark teal (#1c475a)
  body: "0.2 0.2 0.2",
  muted: "0.42 0.42 0.42",
  light: "0.88 0.88 0.88",
  bgCard: "0.95 0.96 0.97",
};

// ── PDF Document Builder ─────────────────────────────────────────────────────

class PDFWriter {
  private objects: string[] = [];
  private pages: number[] = [];
  private fonts: Map<string, { id: number; ref: string }> = new Map();
  private fontObjNums: number[] = [];
  private contentStreams: string[] = [];
  private pageStreamObjNums: number[] = [];
  private offsets: number[] = [];
  private currentContent = "";
  private currentPageObjNum = 0;
  private _length = 0;
  private useUTF16 = false;

  constructor(private fontsUsed: string[] = ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique"]) {
    this.setupFonts();
  }

  private setupFonts(): void {
    let n = 3; // objects 1=catalog, 2=pages, 3+=fonts
    for (const face of this.fontsUsed) {
      this.fonts.set(face, { id: n, ref: `${n} 0 R` });
      this.fontObjNums.push(n);
      n++;
    }
  }

  addPage(): void {
    this.closePage();
    this.contentStreams.push("");
    this.pages.push(this.contentStreams.length);
    this.currentPageObjNum = 0;
    this._length++;
  }

  private closePage(): void {
    if (this.pages.length === 0) return;
    const streamNum = 6 + this.fontObjNums.length + this.pages.length;
    this.currentPageObjNum = streamNum;
    this.pageStreamObjNums.push(streamNum);
  }

  private esc(s: string): string {
    return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  }

  private encodeText(s: string): string {
    // Detect non-ASCII characters
    const needsUnicode = /[^\x00-\x7F]/.test(s);
    if (!needsUnicode) return this.esc(s);

    // UTF-16BE hex encoding
    let hex = "";
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      hex += code.toString(16).padStart(4, "0");
    }
    return `<FEFF${hex}>`;
  }

  // ── Drawing primitives ────────────────────────────────────────────────────

  beginText(x: number, y: number): void {
    this.currentContent += `${x.toFixed(2)} ${y.toFixed(2)} Td `;
  }

  setFont(face: string, size: number): void {
    const f = this.fonts.get(face);
    if (!f) throw new Error(`Font not registered: ${face}`);
    this.currentContent += `/${face.replace("-", "-")} ${size.toFixed(2)} Tf `;
  }

  drawText(s: string): void {
    this.currentContent += `(${this.encodeText(s)}) Tj\n`;
  }

  showText(s: string): void {
    this.currentContent += `(${this.encodeText(s)}) Tj `;
  }

  nextLine(): void {
    this.currentContent += "T*\n";
  }

  setFillColor(rgb: string): void {
    this.currentContent += `${rgb} rg\n`;
  }

  drawHLine(x1: number, x2: number, y: number): void {
    this.currentContent +=
      `${x1.toFixed(2)} ${y.toFixed(2)} m ${x2.toFixed(2)} ${y.toFixed(2)} l S\n`;
  }

  drawRect(x: number, y: number, w: number, h: number, fill = false): void {
    if (fill) {
      this.currentContent +=
        `${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f\n`;
    } else {
      this.currentContent +=
        `${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S\n`;
    }
  }

  // ── High-level layout helpers ────────────────────────────────────────────

  drawTitle(text: string, y: number): number {
    this.setFont("Helvetica-Bold", FONT_SIZES.title);
    this.beginText(MARGIN, y);
    this.drawText(text);
    return y - LINE_HEIGHTS.title - 4;
  }

  drawSubtitle(text: string, y: number): number {
    this.setFont("Helvetica", FONT_SIZES.body);
    this.setFillColor(COLORS.muted);
    this.beginText(MARGIN, y);
    this.drawText(text);
    this.setFillColor(COLORS.body);
    return y - LINE_HEIGHTS.body - 2;
  }

  drawHeading(text: string, y: number): number {
    this.setFillColor(COLORS.primary);
    this.setFont("Helvetica-Bold", FONT_SIZES.heading);
    this.beginText(MARGIN, y);
    this.drawText(text);
    this.setFillColor(COLORS.body);
    return y - LINE_HEIGHTS.heading - 6;
  }

  drawBody(text: string, y: number): number {
    this.setFont("Helvetica", FONT_SIZES.body);
    this.beginText(MARGIN, y);
    this.drawText(text);
    return y - LINE_HEIGHTS.body;
  }

  drawSmall(text: string, y: number): number {
    this.setFont("Helvetica", FONT_SIZES.small);
    this.beginText(MARGIN, y);
    this.drawText(text);
    return y - LINE_HEIGHTS.small;
  }

  drawKPIValue(label: string, value: string, y: number, xOffset = 0): number {
    const x = MARGIN + xOffset;
    this.setFont("Helvetica-Bold", 14);
    this.setFillColor(COLORS.primary);
    this.beginText(x, y);
    this.drawText(value);
    this.setFillColor(COLORS.muted);
    this.setFont("Helvetica", FONT_SIZES.small);
    this.beginText(x, y - 14);
    this.drawText(label);
    this.setFillColor(COLORS.body);
    return y - 30;
  }

  drawTableHeader(cols: { label: string; width: number }[], y: number): number {
    // Background
    this.drawRect(MARGIN, y - 2, CONTENT_W, LINE_HEIGHTS.tableHead + 4, true);
    this.setFillColor(COLORS.primary);
    this.setFont("Helvetica-Bold", FONT_SIZES.tableHead);
    let x = MARGIN + 6;
    for (const col of cols) {
      this.beginText(x, y + 3);
      this.drawText(col.label);
      x += col.width;
    }
    // H-line
    this.setFillColor(COLORS.light);
    this.drawHLine(MARGIN, MARGIN + CONTENT_W, y - 1);
    this.setFillColor(COLORS.body);
    return y - LINE_HEIGHTS.tableHead - 2;
  }

  drawTableRow(cols: { text: string; width: number; align?: "left" | "right" }[], y: number): number {
    let x = MARGIN + 6;
    for (const col of cols) {
      this.setFont("Helvetica", FONT_SIZES.body);
      this.beginText(x, y);
      if (col.align === "right") {
        // Pad left to right-align (simple approach)
        const maxChars = Math.floor(col.width / 5.5);
        const padded = col.text.padStart(maxChars, " ");
        this.drawText(padded);
      } else {
        this.drawText(col.text.substring(0, Math.floor(col.width / 5.5)));
      }
      x += col.width;
    }
    this.drawHLine(MARGIN, MARGIN + CONTENT_W, y - LINE_HEIGHTS.body + 4);
    return y - LINE_HEIGHTS.body - 2;
  }

  drawFooter(): void {
    const y = 30;
    this.setFillColor(COLORS.light);
    this.drawHLine(MARGIN, PAGE_W - MARGIN, y + 14);
    this.setFillColor(COLORS.muted);
    this.setFont("Helvetica-Oblique", FONT_SIZES.small);
    const dateStr = new Date().toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    this.beginText(MARGIN, y);
    this.drawText(`Generated ${dateStr}`);
    this.beginText(PAGE_W - MARGIN - 120, y);
    this.showText("Xacqora Track");
    this.setFillColor(COLORS.body);
  }

  // ── Serialization ────────────────────────────────────────────────────────

  build(): Buffer {
    this.closePage();

    // Build object array
    const objs: string[] = [];

    // Object 1: Catalog
    objs.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    // Object 2: Pages (Kids + Count)
    const kids = this.pageStreamObjNums.map((n) => `${n} 0 R`).join(" ");
    objs.push(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${this.pages.length} >>\nendobj\n`);

    // Objects 3+: Fonts
    for (const face of this.fontsUsed) {
      const f = this.fonts.get(face)!;
      objs.push(
        `${f.id} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /${face} /Encoding /WinAnsiEncoding >>\nendobj\n`,
      );
    }

    // Page objects
    const pageObjNums = this.pageStreamObjNums;
    for (let i = 0; i < this.contentStreams.length; i++) {
      objs.push(
        `${pageObjNums[i]} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${6 + this.fontObjNums.length + i} 0 R /Resources << /Font << ${this.fontEntries()} >> >> >>\nendobj\n`,
      );
    }

    // Content stream objects
    let streamObjNum = 6 + this.fontObjNums.length + this.contentStreams.length;
    for (let i = 0; i < this.contentStreams.length; i++) {
      const stream = `${this.wrapContent(this.contentStreams[i])}`;
      objs.push(
        `${streamObjNum} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
      );
      streamObjNum++;
    }

    // Build xref + trailer
    const xrefOffset = 0; // will be set below
    const parts: string[] = [];
    parts.push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    const offsets: number[] = [];
    let pos = 0;
    offsets.push(pos);
    for (const obj of objs) {
      parts.push(obj);
      pos += Buffer.byteLength(obj, "utf8");
      offsets.push(pos);
    }

    // Write xref
    const xrefStart = pos;
    parts.unshift("");
    let header = `xref\n0 ${objs.length + 1}\n`;
    header += "0000000000 65535 f \n";
    for (const off of offsets) {
      header += `${off.toString().padStart(10, "0")} 00000 n \n`;
    }

    const xrefSection = header + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
    parts.push(xrefSection);

    return Buffer.concat(parts.map((p) => Buffer.from(p, "utf8")));
  }

  private fontEntries(): string {
    let entries = "";
    for (const [face, f] of this.fonts) {
      entries += `/${face} ${f.ref} `;
    }
    return entries;
  }

  private wrapContent(raw: string): string {
    // Wrap stream content in BT/ET and ensure proper structure
    return `q\nBT\n${raw}ET\nQ\n`;
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Generate a US Letter PDF weekly client summary.
 * Returns a Node.js Buffer.
 */
export function generateWeeklyClientSummary(data: WeeklySummaryData): Buffer {
  const pdf = new PDFWriter();
  let y: number;

  // ── Page 1 ──────────────────────────────────────────────────────────────
  pdf.addPage();
  y = PAGE_H - MARGIN;

  // Header bar
  pdf.setFillColor(COLORS.primary);
  pdf.drawRect(0, y - 36, PAGE_W, 48, true);
  pdf.setFillColor("1 1 1");
  y = PAGE_H - MARGIN - 4;
  pdf.setFont("Helvetica-Bold", FONT_SIZES.title);
  pdf.beginText(MARGIN, y);
  pdf.drawText(data.clientName);
  pdf.setFillColor(COLORS.primary);

  // Period subtitle
  y -= LINE_HEIGHTS.heading + 4;
  pdf.setFont("Helvetica", FONT_SIZES.body);
  pdf.beginText(MARGIN, y);
  const fromStr = data.period.from.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  const toStr = data.period.to.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  pdf.drawText(`Period: ${fromStr} – ${toStr}`);
  pdf.setFillColor(COLORS.body);

  // ── Summary Cards ───────────────────────────────────────────────────────
  y -= 30;
  const cardH = 56;
  const cardW = (CONTENT_W - 36) / 4;

  const kpis = [
    { label: "Total Leads", value: data.leads.total.toString() },
    { label: "New Leads", value: data.leads.new.toString() },
    { label: "Converted", value: data.leads.converted.toString() },
    { label: "ROAS", value: data.adSpend.total > 0 ? `${(data.revenue.total / data.adSpend.total).toFixed(2)}x` : "N/A" },
  ];

  // Revenue & Ad Spend on page 2 with cards — actually fit 6 cards across 2 rows
  y -= 12;
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 4; col++) {
      const idx = row * 4 + col;
      if (idx >= kpis.length) break;
      const cx = MARGIN + col * (cardW + 9);
      // Card background
      pdf.setFillColor("0.94 0.95 0.96");
      pdf.drawRect(cx, y - cardH, cardW, cardH, true);
      // Label
      pdf.setFillColor(COLORS.muted);
      pdf.setFont("Helvetica", FONT_SIZES.small);
      pdf.beginText(cx + 8, y - 12);
      pdf.drawText(kpis[idx].label);
      // Value
      pdf.setFillColor(COLORS.primary);
      pdf.setFont("Helvetica-Bold", 16);
      pdf.beginText(cx + 8, y - 30);
      pdf.drawText(kpis[idx].value);
      pdf.setFillColor(COLORS.body);
    }
    y -= cardH + 10;
  }

  // Revenue & Ad Spend (full width cards)
  y -= 4;
  const wideCards = [
    { label: `Total Revenue`, value: `${data.revenue.currency} ${fmtNum(data.revenue.total)}` },
    { label: `Total Ad Spend`, value: `${data.adSpend.currency} ${fmtNum(data.adSpend.total)}` },
  ];
  const wideW = (CONTENT_W - 12) / 2;
  for (let col = 0; col < wideCards.length; col++) {
    const cx = MARGIN + col * (wideW + 12);
    pdf.setFillColor("0.94 0.95 0.96");
    pdf.drawRect(cx, y - 44, wideW, 44, true);
    pdf.setFillColor(COLORS.muted);
    pdf.setFont("Helvetica", FONT_SIZES.small);
    pdf.beginText(cx + 8, y - 12);
    pdf.drawText(wideCards[col].label);
    pdf.setFillColor(COLORS.primary);
    pdf.setFont("Helvetica-Bold", 14);
    pdf.beginText(cx + 8, y - 30);
    pdf.drawText(wideCards[col].value);
    pdf.setFillColor(COLORS.body);
  }
  y -= 56;

  // ── Top Campaigns Table ─────────────────────────────────────────────────
  pdf.drawHLine(MARGIN, PAGE_W - MARGIN, y);
  y -= 10;
  y = pdf.drawHeading("Top Campaigns", y);

  if (data.topCampaigns.length > 0) {
    const colWidths = [
      { label: "Campaign", width: CONTENT_W * 0.48 },
      { label: "Spend", width: CONTENT_W * 0.26 },
      { label: "Leads", width: CONTENT_W * 0.26 },
    ];
    y = pdf.drawTableHeader(colWidths, y);
    for (const camp of data.topCampaigns) {
      if (y < 80) {
        // Start new page
        pdf.addPage();
        y = PAGE_H - MARGIN;
        y = pdf.drawHeading("Top Campaigns (continued)", y);
        y = pdf.drawTableHeader(colWidths, y);
      }
      y = pdf.drawTableRow(
        [
          { text: camp.name, width: CONTENT_W * 0.48 },
          { text: `${data.adSpend.currency} ${fmtNum(camp.spend)}`, width: CONTENT_W * 0.26, align: "right" },
          { text: camp.leads.toString(), width: CONTENT_W * 0.26, align: "right" },
        ],
        y,
      );
    }
  } else {
    y = pdf.drawBody("No campaign data available for this period.", y);
  }

  // ── Attribution Breakdown ───────────────────────────────────────────────
  y -= 14;
  pdf.drawHLine(MARGIN, PAGE_W - MARGIN, y);
  y -= 10;
  y = pdf.drawHeading("Attribution Breakdown", y);

  const totalAttr = data.attribution.firstTouch + data.attribution.lastTouch + data.attribution.adSet;
  const attrs = [
    { label: "First-Touch", value: data.attribution.firstTouch },
    { label: "Last-Touch", value: data.attribution.lastTouch },
    { label: "Ad-Set (Linear)", value: data.attribution.adSet },
  ];

  // Bar chart-like representation
  for (const attr of attrs) {
    const pct = totalAttr > 0 ? (attr.value / totalAttr) : 0;
    const barW = pct * (CONTENT_W - 80);

    pdf.setFont("Helvetica", FONT_SIZES.body);
    pdf.beginText(MARGIN, y);
    pdf.drawText(`${attr.label}: ${attr.value} (${(pct * 100).toFixed(1)}%)`);
    y -= LINE_HEIGHTS.body;

    // Bar
    pdf.setFillColor("0.94 0.95 0.96");
    pdf.drawRect(MARGIN, y - 8, CONTENT_W, 10, true);
    pdf.setFillColor(COLORS.primary);
    pdf.drawRect(MARGIN, y - 8, barW, 10, true);
    pdf.setFillColor(COLORS.body);
    y -= 20;
  }

  // Footer
  pdf.drawFooter();

  return pdf.build();
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function fmtNum(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
