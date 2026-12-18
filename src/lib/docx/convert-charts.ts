import { AlignmentType, ImageRun, Paragraph } from "docx";
import { formatColorBarNumber, formatColorBarPercent, parseColorBarSpec } from "@/lib/colorbar";
import {
  buildSvgChart, CHART_CENTER, CHART_DONUT_RING_RADIUS, CHART_DONUT_RING_STROKE_WIDTH,
  CHART_OUTER_RADIUS, CHART_SVG_SIZE, type ChartKind,
} from "@/lib/pie-chart";
import { formatMessage, getDictionary } from "@/lib/i18n";
import { decodeDocxRasterDataUrl, scaleImageDimensions } from "./assets";
import type { ResolvedDocxTheme } from "./theme";
import type { DocxBodyConversionContext, MdastNode } from "./convert-body";

export type ChartDirective = { kind: "colorbar"; spec: string } | { kind: ChartKind; title: string; spec: string };
export interface BuiltChartSvg { svg: string; width: number; height: number; altText: string; }
export type SvgPngRasterizer = (svg: string, width: number, height: number) => Promise<Uint8Array>;

/** Valid 1x1 transparent PNG used when browser canvas rasterization is unavailable or fails. */
export const FALLBACK_TRANSPARENT_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00,
  0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const CHART_DIRECTIVE_REGEX = /<!--\s*(?:(colorbar)\s*:\s*([\s\S]*?)|(pie|donut)(?:\s*\(([^)\r\n]+)\))?\s*:\s*([\s\S]*?))\s*-->/gi;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47] as const;

const escapeXml = (v: string): string => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const svgFontStack = (primary: string): string => { const c = primary.replace(/["'<>]/g, "").trim(); return escapeXml(c ? `${c}, sans-serif` : "sans-serif"); };
const isPngBytes = (b: Uint8Array | null | undefined): b is Uint8Array => !!b && b.length >= 24 && PNG_MAGIC.every((m, i) => b[i] === m);

function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) units += ch.charCodeAt(0) > 0xff ? 1.0 : 0.58;
  return Math.ceil(units * fontSize);
}

function truncateText(text: string, maxWidth: number, fontSize: number): string {
  if (estimateTextWidth(text, fontSize) <= maxWidth) return text;
  let out = "";
  for (const ch of text) { if (estimateTextWidth(`${out}${ch}…`, fontSize) > maxWidth) break; out += ch; }
  return out ? `${out}…` : "…";
}

function wrapSvgFrame(width: number, height: number, theme: ResolvedDocxTheme, defs: string, body: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `${defs}<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="6" fill="#${theme.colors.bgSubtle}" stroke="#${theme.colors.border}" stroke-width="1"/>${body}</svg>`
  );
}

export function parseChartDirectivesFromHtml(rawHtml: string): ChartDirective[] {
  if (!rawHtml) return [];
  const directives: ChartDirective[] = [];
  CHART_DIRECTIVE_REGEX.lastIndex = 0;
  for (const m of rawHtml.matchAll(CHART_DIRECTIVE_REGEX)) {
    if (m[1]) directives.push({ kind: "colorbar", spec: (m[2] ?? "").trim() });
    else if (m[3]) directives.push({ kind: m[3].toLowerCase() === "donut" ? "donut" : "pie", title: (m[4] ?? "").trim(), spec: (m[5] ?? "").trim() });
  }
  return directives;
}

export function buildColorBarSvg(rawSpec: string, theme: ResolvedDocxTheme): BuiltChartSvg | null {
  const parsed = parseColorBarSpec(rawSpec);
  if (!parsed) return null;

  const width = Math.min(600, Math.max(400, theme.pageLayout.contentWidthPx));
  const padX = 16, padY = 14, innerW = width - padX * 2, barH = 28;
  const bodyFont = svgFontStack(theme.fonts.body), headFont = svgFontStack(theme.fonts.heading);
  const totalText = formatMessage(getDictionary(theme.lang).markdown.colorbarTotal, { total: formatColorBarNumber(parsed.total) });
  const barParts = [`<rect x="${padX}" y="${padY}" width="${innerW}" height="${barH}" rx="4" fill="#e2e8f0"/>`];
  const positive = parsed.segments.filter((s) => s.widthPercent > 0);

  if (positive.length === 0) {
    barParts.push(`<text x="${padX + innerW / 2}" y="${padY + barH / 2}" dy="0.35em" text-anchor="middle" font-family="${bodyFont}" font-size="11" fill="#${theme.colors.muted}">0</text>`);
  } else {
    let curX = padX;
    const segParts: string[] = [];
    positive.forEach((seg, idx) => {
      const segW = idx === positive.length - 1 ? Math.max(0, padX + innerW - curX) : Math.round((seg.widthPercent / 100) * innerW * 100) / 100;
      segParts.push(`<rect x="${curX}" y="${padY}" width="${segW}" height="${barH}" fill="${seg.color}"/>`);
      if (idx > 0) segParts.push(`<line x1="${curX}" y1="${padY}" x2="${curX}" y2="${padY + barH}" stroke="#ffffff" stroke-opacity="0.8" stroke-width="1"/>`);
      if (seg.showInBarLabel && segW >= 28) {
        segParts.push(`<text x="${curX + segW / 2}" y="${padY + barH / 2}" dy="0.35em" text-anchor="middle" font-family="${headFont}" font-size="11" font-weight="700" fill="${seg.textColor}">${escapeXml(formatColorBarPercent(seg.displayPercent))}</text>`);
      }
      curX += segW;
    });
    barParts.push(`<g clip-path="url(#cb-track)">${segParts.join("")}</g>`);
  }

  const rowH = 18, fs = 10.5;
  let lx = padX, ly = padY + barH + 14;
  const legendParts: string[] = [];
  for (const seg of parsed.segments) {
    const valStr = `${formatColorBarNumber(seg.value)} (${formatColorBarPercent(seg.displayPercent)})`;
    const labelW = estimateTextWidth(seg.label, fs);
    const itemW = 33 + labelW + estimateTextWidth(valStr, fs);
    if (lx > padX && lx + itemW > padX + innerW) { lx = padX; ly += rowH; }
    legendParts.push(
      `<rect x="${lx}" y="${ly + 3}" width="10" height="10" rx="2" fill="${seg.color}"/>` +
      `<text x="${lx + 15}" y="${ly + 8}" dy="0.35em" font-family="${bodyFont}" font-size="${fs}" font-weight="600" fill="#${theme.colors.text}">${escapeXml(seg.label)}</text>` +
      `<text x="${lx + 19 + labelW}" y="${ly + 8}" dy="0.35em" font-family="${bodyFont}" font-size="${fs}" fill="#${theme.colors.muted}">${escapeXml(valStr)}</text>`
    );
    lx += itemW;
  }
  if (lx > padX && lx + estimateTextWidth(totalText, fs) + 8 > padX + innerW) { lx = padX; ly += rowH; }
  legendParts.push(`<text x="${lx}" y="${ly + 8}" dy="0.35em" font-family="${headFont}" font-size="${fs}" font-weight="700" fill="#${theme.colors.primary}">${escapeXml(totalText)}</text>`);

  const height = ly + rowH + padY - 2;
  const altText = parsed.segments.map((s) => `${s.label} ${formatColorBarNumber(s.value)} (${formatColorBarPercent(s.displayPercent)})`).join(", ") || "Colorbar";
  const svg = wrapSvgFrame(width, height, theme, `<defs><clipPath id="cb-track"><rect x="${padX}" y="${padY}" width="${innerW}" height="${barH}" rx="4"/></clipPath></defs>`, `${barParts.join("")}${legendParts.join("")}`);
  return { svg, width, height, altText };
}

export function buildPieOrDonutSvg(kind: ChartKind, rawSpec: string, rawTitle: string, theme: ResolvedDocxTheme): BuiltChartSvg | null {
  const chart = buildSvgChart(kind, rawSpec, rawTitle);
  if (!chart) return null;

  const width = Math.min(540, Math.max(400, theme.pageLayout.contentWidthPx));
  const pad = 16, titleH = chart.title ? 24 : 0, legendRowH = 22, legendTotalH = chart.segments.length * legendRowH + 26;
  const bodyH = Math.max(CHART_SVG_SIZE, legendTotalH), height = pad * 2 + titleH + bodyH, bodyY = pad + titleH;
  const chartY = bodyY + Math.floor((bodyH - CHART_SVG_SIZE) / 2);
  const bodyFont = svgFontStack(theme.fonts.body), headFont = svgFontStack(theme.fonts.heading);
  const totalWord = getDictionary(theme.lang).markdown.chartTotal;

  const chartParts: string[] = [];
  if (chart.slices.length === 0) {
    chartParts.push(kind === "donut"
      ? `<circle cx="${CHART_CENTER}" cy="${CHART_CENTER}" r="${CHART_DONUT_RING_RADIUS}" fill="none" stroke="#e2e8f0" stroke-width="${CHART_DONUT_RING_STROKE_WIDTH}"/>`
      : `<circle cx="${CHART_CENTER}" cy="${CHART_CENTER}" r="${CHART_OUTER_RADIUS}" fill="#e2e8f0"/><text x="${CHART_CENTER}" y="${CHART_CENTER}" dy="0.35em" text-anchor="middle" font-family="${headFont}" font-size="16" font-weight="700" fill="#64748b">0</text>`);
  } else {
    for (const s of chart.slices) {
      if (s.isFullCircle) {
        chartParts.push(kind === "donut"
          ? `<circle cx="${CHART_CENTER}" cy="${CHART_CENTER}" r="${CHART_DONUT_RING_RADIUS}" fill="none" stroke="${s.color}" stroke-width="${CHART_DONUT_RING_STROKE_WIDTH}"/>`
          : `<circle cx="${CHART_CENTER}" cy="${CHART_CENTER}" r="${CHART_OUTER_RADIUS}" fill="${s.color}"/>`);
      } else if (s.pathD) {
        chartParts.push(`<path d="${s.pathD}" fill="${s.color}" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/>`);
      }
    }
    for (const s of chart.slices) {
      if (s.showLabel) chartParts.push(`<text x="${s.labelX}" y="${s.labelY}" dy="0.35em" text-anchor="middle" font-family="${headFont}" font-size="11" font-weight="700" fill="${s.textColor}">${escapeXml(formatColorBarPercent(s.displayPercent))}</text>`);
    }
  }
  if (kind === "donut") {
    chartParts.push(
      `<text x="${CHART_CENTER}" y="${CHART_CENTER - 6}" dy="0.35em" text-anchor="middle" font-family="${headFont}" font-size="18" font-weight="700" fill="#1e293b">${escapeXml(chart.totalLabel)}</text>` +
      `<text x="${CHART_CENTER}" y="${CHART_CENTER + 14}" dy="0.35em" text-anchor="middle" font-family="${bodyFont}" font-size="9.5" font-weight="600" fill="#64748b">${escapeXml(totalWord)}</text>`
    );
  }

  const legendX = pad + CHART_SVG_SIZE + 18, legendRightX = width - pad;
  const legendStartY = bodyY + Math.floor((bodyH - legendTotalH) / 2);
  const legendParts = chart.segments.map((seg, idx) => {
    const ry = legendStartY + idx * legendRowH;
    const valStr = `${formatColorBarNumber(seg.value)} (${formatColorBarPercent(seg.displayPercent)})`;
    const maxLabelW = Math.max(40, legendRightX - legendX - 28 - estimateTextWidth(valStr, 10.5));
    return (
      `<rect x="${legendX}" y="${ry + 4}" width="10" height="10" rx="2" fill="${seg.color}"/>` +
      `<text x="${legendX + 16}" y="${ry + 9}" dy="0.35em" font-family="${bodyFont}" font-size="11" font-weight="600" fill="#${theme.colors.text}">${escapeXml(truncateText(seg.label, maxLabelW, 11))}</text>` +
      `<text x="${legendRightX}" y="${ry + 9}" dy="0.35em" text-anchor="end" font-family="${bodyFont}" font-size="10.5" fill="#${theme.colors.muted}">${escapeXml(valStr)}</text>`
    );
  });
  const totalY = legendStartY + chart.segments.length * legendRowH + 4;
  legendParts.push(
    `<line x1="${legendX}" y1="${totalY}" x2="${legendRightX}" y2="${totalY}" stroke="#${theme.colors.border}" stroke-width="1"/>` +
    `<text x="${legendX}" y="${totalY + 14}" dy="0.35em" font-family="${headFont}" font-size="11" font-weight="700" fill="#${theme.colors.primary}">${escapeXml(totalWord)}</text>` +
    `<text x="${legendRightX}" y="${totalY + 14}" dy="0.35em" text-anchor="end" font-family="${headFont}" font-size="11" font-weight="700" fill="#${theme.colors.primary}">${escapeXml(chart.totalLabel)}</text>`
  );

  const titleEl = chart.title ? `<text x="${pad}" y="${pad + 10}" dy="0.35em" font-family="${headFont}" font-size="13" font-weight="700" fill="#${theme.colors.primary}">${escapeXml(chart.title)}</text>` : "";
  const summary = chart.segments.map((s) => `${s.label} ${formatColorBarNumber(s.value)} (${formatColorBarPercent(s.displayPercent)})`).join(", ");
  const altText = chart.title ? `${chart.title}: ${summary}` : summary || kind;
  return { svg: wrapSvgFrame(width, height, theme, "", `${titleEl}<g transform="translate(${pad}, ${chartY})">${chartParts.join("")}</g>${legendParts.join("")}`), width, height, altText };
}

export const buildChartSvgForDirective = (d: ChartDirective, theme: ResolvedDocxTheme): BuiltChartSvg | null =>
  d.kind === "colorbar" ? buildColorBarSvg(d.spec, theme) : buildPieOrDonutSvg(d.kind, d.spec, d.title, theme);

/** Rasterizes an SVG string to PNG bytes via browser `<canvas>` for older Word fallback support. */
export async function rasterizeSvgToPng(svg: string, width: number, height: number): Promise<Uint8Array> {
  if (!svg || width <= 0 || height <= 0 || typeof document === "undefined" || typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return FALLBACK_TRANSPARENT_PNG_BYTES;
  let objectUrl: string | null = null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * 2));
    canvas.height = Math.max(1, Math.round(height * 2));
    const ctx = canvas.getContext("2d");
    if (!ctx) return FALLBACK_TRANSPARENT_PNG_BYTES;
    objectUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const timer = setTimeout(() => reject(new Error("SVG load timeout")), 5000);
      el.onload = () => { clearTimeout(timer); resolve(el); };
      el.onerror = () => { clearTimeout(timer); reject(new Error("SVG load error")); };
      el.src = objectUrl!;
    });
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    if (typeof canvas.toBlob === "function") {
      const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (pngBlob && typeof pngBlob.arrayBuffer === "function") {
        const bytes = new Uint8Array(await pngBlob.arrayBuffer());
        if (isPngBytes(bytes)) return bytes;
      }
    }
    if (typeof canvas.toDataURL === "function") {
      const decoded = decodeDocxRasterDataUrl(canvas.toDataURL("image/png"));
      if (decoded && isPngBytes(decoded.data)) return decoded.data;
    }
    return FALLBACK_TRANSPARENT_PNG_BYTES;
  } catch { return FALLBACK_TRANSPARENT_PNG_BYTES; }
  finally { if (objectUrl && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(objectUrl); }
}

export async function preRenderChartFallbacks(root: MdastNode, theme: ResolvedDocxTheme, rasterizer: SvgPngRasterizer = rasterizeSvgToPng): Promise<Map<string, Uint8Array>> {
  const uniqueCharts = new Map<string, BuiltChartSvg>();
  const walk = (node: MdastNode) => {
    if (node.type === "html" && typeof node.value === "string") {
      for (const d of parseChartDirectivesFromHtml(node.value)) {
        const built = buildChartSvgForDirective(d, theme);
        if (built && !uniqueCharts.has(built.svg)) uniqueCharts.set(built.svg, built);
      }
    }
    if (Array.isArray(node.children)) for (const child of node.children) walk(child);
  };
  walk(root);
  const fallbacks = new Map<string, Uint8Array>();
  await Promise.all(Array.from(uniqueCharts.values()).map(async (built) => {
    try {
      const png = await rasterizer(built.svg, built.width, built.height);
      fallbacks.set(built.svg, isPngBytes(png) ? png : FALLBACK_TRANSPARENT_PNG_BYTES);
    } catch { fallbacks.set(built.svg, FALLBACK_TRANSPARENT_PNG_BYTES); }
  }));
  return fallbacks;
}

export function convertChartDirectivesToBlocks(rawHtml: string, ctx: DocxBodyConversionContext): Paragraph[] | null {
  const directives = parseChartDirectivesFromHtml(rawHtml);
  if (directives.length === 0) return null;
  const encoder = new TextEncoder();
  const paragraphs: Paragraph[] = [];
  for (const directive of directives) {
    const built = buildChartSvgForDirective(directive, ctx.theme);
    if (!built) continue;
    const scaled = scaleImageDimensions(built.width, built.height, ctx.theme.pageLayout.contentWidthPx);
    const fallbackPng = ctx.chartPngFallbacks?.get(built.svg) ?? FALLBACK_TRANSPARENT_PNG_BYTES;
    paragraphs.push(new Paragraph({
      alignment: AlignmentType.CENTER, spacing: { before: 120, after: 160 },
      children: [new ImageRun({
        type: "svg", data: encoder.encode(built.svg), fallback: { type: "png", data: fallbackPng },
        transformation: { width: scaled.width, height: scaled.height },
        altText: { name: built.altText, title: built.altText, description: built.altText },
      })],
    }));
  }
  return paragraphs;
}
