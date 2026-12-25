import {
  AlignmentType, BorderStyle, HeightRule, HorizontalPositionRelativeFrom, ImageRun,
  LineRuleType, PageOrientation as DocxPageOrientation, Paragraph, Table, TableBorders,
  TableCell, TableLayoutType, TableRow, TabStopType, TextRun, TextWrappingType,
  VerticalAlign, VerticalPositionRelativeFrom, WidthType,
  type ISectionOptions, type ParagraphChild,
} from "docx";
import type { CoverOverlayMode, DocumentFrontmatter } from "@/types/document";
import { decodeDocxRasterDataUrl, resolveDocxAssetDataUrl, scaleImageDimensions, type DecodedDocxImage } from "./assets";
import { buildUnnumberedCoverSectionProperties, normalizeSingleLineTitle, resolveConfidentialLabel } from "./header-footer";
import { normalizeHexColor, type ResolvedDocxTheme } from "./theme";

export type RgbaPixel = readonly [number, number, number, number];
export type CoverBackgroundKind = "cover" | "back-cover";
export type CoverOverlayFadeMode = "light-fade" | "dark-fade";

export interface CoverBackgroundCompositeInput {
  kind: CoverBackgroundKind;
  dataUrl: string;
  overlayMode: CoverOverlayFadeMode;
  widthPx: number;
  heightPx: number;
}

export type CoverBackgroundCompositor = (
  input: CoverBackgroundCompositeInput
) => Promise<DecodedDocxImage | Uint8Array | null>;

export interface PreRenderedCoverBackgrounds {
  cover?: DecodedDocxImage;
  backCover?: DecodedDocxImage;
}

export interface CoverPalette {
  bgColor: string | null;
  leftStripeColor: string | null;
  accentColor: string;
  titleColor: string;
  subtitleColor: string;
  recipientColor: string;
  authorColor: string;
  dateColor: string;
  metaBorderColor: string;
  overlayMode: CoverOverlayMode;
}

export interface BackCoverPalette {
  bgColor: string | null;
  titleColor: string;
  dividerColor: string;
  textColor: string;
  metaColor: string;
  borderColor: string;
  overlayMode: CoverOverlayMode;
}

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const TITLE_BREAK_RE = /(?:\\n|\r?\n|<br\s*\/?>)/i;
const LIGHT_FADE_PIXELS: readonly RgbaPixel[] = [240, 232, 214, 184, 130, 56, 15, 0].map((a) => [255, 255, 255, a] as const);
const DARK_FADE_PIXELS: readonly RgbaPixel[] = [224, 212, 184, 154, 108, 51, 14, 0].map((a) => [15, 23, 42, a] as const);
const MAX_COMPOSITE_CANVAS_DIM = 1600;
const COVER_IMAGE_LOAD_TIMEOUT_MS = 5000;

function detectCompositeRasterType(bytes: Uint8Array): "png" | "jpg" | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpg" : null;
}

function normalizeCompositedImage(
  result: DecodedDocxImage | Uint8Array | null | undefined,
  fallbackWidthPx: number,
  fallbackHeightPx: number
): DecodedDocxImage | undefined {
  if (!result) return undefined;
  if (result instanceof Uint8Array) {
    const type = detectCompositeRasterType(result);
    return type ? { type, data: result, widthPx: fallbackWidthPx, heightPx: fallbackHeightPx } : undefined;
  }
  const validDims = Number.isFinite(result.widthPx) && result.widthPx > 0 && Number.isFinite(result.heightPx) && result.heightPx > 0;
  return result.data instanceof Uint8Array && (result.type === "png" || result.type === "jpg") && detectCompositeRasterType(result.data) === result.type && validDims
    ? result
    : undefined;
}

/** Composites a cover/back-cover image with its fade overlay onto an opaque PNG via browser `<canvas>`. */
export async function compositeCoverBackgroundInBrowser(
  input: CoverBackgroundCompositeInput
): Promise<DecodedDocxImage | null> {
  if (!input || typeof input !== "object") return null;
  const { kind, dataUrl, overlayMode, widthPx, heightPx } = input;
  if (
    (kind !== "cover" && kind !== "back-cover") ||
    (overlayMode !== "light-fade" && overlayMode !== "dark-fade") ||
    typeof dataUrl !== "string" ||
    !Number.isFinite(widthPx) || widthPx <= 0 ||
    !Number.isFinite(heightPx) || heightPx <= 0 ||
    typeof document === "undefined" ||
    typeof Image === "undefined"
  ) {
    return null;
  }
  const safeDataUrl = dataUrl.trim();
  if (!decodeDocxRasterDataUrl(safeDataUrl)) {
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    if (
      typeof canvas.getContext !== "function" ||
      (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent) && typeof HTMLCanvasElement !== "undefined" && canvas.getContext === HTMLCanvasElement.prototype.getContext)
    ) return null;
    const scale = Math.min(2, MAX_COMPOSITE_CANVAS_DIM / Math.max(widthPx, heightPx));
    const canvasW = Math.max(1, Math.round(widthPx * scale));
    const canvasH = Math.max(1, Math.round(heightPx * scale));
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const timer = setTimeout(() => reject(new Error("Cover image load timeout")), COVER_IMAGE_LOAD_TIMEOUT_MS);
      el.onload = () => { clearTimeout(timer); resolve(el); };
      el.onerror = () => { clearTimeout(timer); reject(new Error("Cover image load error")); };
      el.src = safeDataUrl;
    });

    ctx.fillStyle = overlayMode === "dark-fade" ? "#0f172a" : "#ffffff";
    ctx.fillRect(0, 0, canvasW, canvasH);

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (srcW > 0 && srcH > 0) {
      const srcRatio = srcW / srcH, dstRatio = canvasW / canvasH;
      const sw = srcRatio > dstRatio ? srcH * dstRatio : srcW;
      const sh = srcRatio > dstRatio ? srcH : srcW / dstRatio;
      ctx.drawImage(img, (srcW - sw) / 2, (srcH - sh) / 2, sw, sh, 0, 0, canvasW, canvasH);
    } else {
      ctx.drawImage(img, 0, 0, canvasW, canvasH);
    }

    if (kind === "cover") {
      const grad = ctx.createLinearGradient(0, 0, canvasW, 0);
      const stops: readonly [number, string][] = overlayMode === "light-fade"
        ? [[0, "rgba(255,255,255,0.94)"], [0.46, "rgba(255,255,255,0.84)"], [0.76, "rgba(255,255,255,0.22)"], [1, "rgba(255,255,255,0)"]]
        : [[0, "rgba(15,23,42,0.88)"], [0.48, "rgba(15,23,42,0.72)"], [0.78, "rgba(15,23,42,0.20)"], [1, "rgba(15,23,42,0)"]];
      for (const [offset, color] of stops) grad.addColorStop(offset, color);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = overlayMode === "light-fade" ? "rgba(255,255,255,0.82)" : "rgba(15,23,42,0.82)";
    }
    ctx.fillRect(0, 0, canvasW, canvasH);

    if (typeof canvas.toBlob === "function") {
      const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (pngBlob && typeof pngBlob.arrayBuffer === "function") {
        const bytes = new Uint8Array(await pngBlob.arrayBuffer());
        if (detectCompositeRasterType(bytes) === "png") return { type: "png", data: bytes, widthPx: canvasW, heightPx: canvasH };
      }
    }
    if (typeof canvas.toDataURL === "function") {
      const decoded = decodeDocxRasterDataUrl(canvas.toDataURL("image/png"));
      if (decoded?.type === "png") return decoded;
    }
    return null;
  } catch { return null; }
}

/** Pre-composites cover and back-cover fade overlays into single opaque raster images when supported. */
export async function preRenderCoverBackgrounds(
  fm: DocumentFrontmatter,
  theme: ResolvedDocxTheme,
  assets: Record<string, string> = {},
  compositor: CoverBackgroundCompositor = compositeCoverBackgroundInBrowser
): Promise<PreRenderedCoverBackgrounds> {
  const overlayMode = resolveOverlay(fm.cover_overlay);
  if (overlayMode === "none" || overlayMode === "none-dark") return {};

  const { widthPx, heightPx } = resolvePagePx(theme);
  const result: PreRenderedCoverBackgrounds = {};
  const resolveTarget = (enabled: boolean, src: string): string | null => {
    if (!enabled || !src.trim()) return null;
    const { dataUrl } = resolveDocxAssetDataUrl(src, assets);
    return dataUrl && decodeDocxRasterDataUrl(dataUrl) ? dataUrl : null;
  };
  const targets: Array<[CoverBackgroundKind, string]> = [];
  const coverUrl = resolveTarget(fm.cover, fm.cover_image);
  const backUrl = resolveTarget(fm.back_cover, fm.back_cover_image);
  if (coverUrl) targets.push(["cover", coverUrl]);
  if (backUrl) targets.push(["back-cover", backUrl]);

  await Promise.all(targets.map(async ([kind, dataUrl]) => {
    try {
      const composited = normalizeCompositedImage(await compositor({ kind, dataUrl, overlayMode, widthPx, heightPx }), widthPx, heightPx);
      if (composited) result[kind === "cover" ? "cover" : "backCover"] = composited;
    } catch { /* Fall back to two-layer floating overlay in buildBackgroundParagraph */ }
  }));
  return result;
}

function u32BE(buf: Uint8Array, off: number, val: number): void {
  buf.set([(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff], off);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  u32BE(out, 0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) {
    crc ^= out[i];
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  u32BE(out, 8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}

/** Encodes a 1-row 8-bit RGBA PNG (browser & Node safe, uncompressed DEFLATE) for backgrounds/overlays. */
export function encodeRgbaRowPng(pixels: readonly RgbaPixel[]): Uint8Array {
  const w = Math.max(1, pixels.length);
  const ihdr = new Uint8Array(13);
  u32BE(ihdr, 0, w);
  u32BE(ihdr, 4, 1);
  ihdr.set([8, 6], 8);
  const raw = new Uint8Array(1 + w * 4);
  for (let i = 0; i < w; i++) {
    const [r, g, b, a] = pixels[i] ?? [0, 0, 0, 255];
    raw.set([r & 0xff, g & 0xff, b & 0xff, a & 0xff], 1 + i * 4);
  }
  let s1 = 1;
  let s2 = 0;
  for (const byte of raw) {
    s1 = (s1 + byte) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  const len = raw.length;
  const nlen = ~len & 0xffff;
  const zlib = new Uint8Array(11 + len);
  zlib.set([0x78, 0x01, 0x01, len & 0xff, (len >>> 8) & 0xff, nlen & 0xff, (nlen >>> 8) & 0xff]);
  zlib.set(raw, 7);
  u32BE(zlib, 7 + len, ((s2 << 16) | s1) >>> 0);
  const parts = [PNG_SIG, pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib), pngChunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  parts.reduce((pos, p) => (out.set(p, pos), pos + p.length), 0);
  return out;
}

function hexPixel(hex: string): RgbaPixel {
  const c = normalizeHexColor(hex) ?? "1E3A5F";
  return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16), 255];
}
const resolveOverlay = (mode: CoverOverlayMode | undefined): CoverOverlayMode =>
  mode === "dark-fade" || mode === "none" || mode === "none-dark" ? mode : "light-fade";
const resolveRaster = (src: string, assets: Record<string, string>): DecodedDocxImage | null => {
  if (!src.trim()) return null;
  const { dataUrl } = resolveDocxAssetDataUrl(src, assets);
  return dataUrl ? decodeDocxRasterDataUrl(dataUrl) : null;
};
const COVER_FRAME_MIN_HEIGHT_TWIPS = 1440;
const COVER_FRAME_MIN_BUFFER_TWIPS = 720;
const NONE_CELL_BORDER = { style: BorderStyle.NONE, size: 0, color: "auto" } as const;

function toNonNegativeTwips(value: number | string | undefined, fallback: number): number {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

/** Computes the 1x1 frame height slightly below printable height to prevent trailing blank pages. */
export function resolveCoverFrameHeightTwips(theme: ResolvedDocxTheme): number {
  const isLand = theme.pageLayout.size.orientation === DocxPageOrientation.LANDSCAPE;
  const pageH = toNonNegativeTwips(isLand ? theme.pageLayout.size.width : theme.pageLayout.size.height, 16838);
  const printableH = Math.max(
    COVER_FRAME_MIN_HEIGHT_TWIPS,
    pageH - toNonNegativeTwips(theme.pageLayout.margin.top, 0) - toNonNegativeTwips(theme.pageLayout.margin.bottom, 0)
  );
  const trailingLine = theme.lineSpacing;
  const buffer = Math.max(COVER_FRAME_MIN_BUFFER_TWIPS, Math.round(trailingLine * 1.5) + 120);
  return Math.max(COVER_FRAME_MIN_HEIGHT_TWIPS, Math.round(printableH - buffer));
}

function buildCoverFrameTable(
  theme: ResolvedDocxTheme,
  cellChildren: readonly (Paragraph | Table)[],
  verticalAlign: typeof VerticalAlign.CENTER | typeof VerticalAlign.BOTTOM
): Table {
  const w = theme.pageLayout.contentWidthTwips;
  const safeChildren: readonly (Paragraph | Table)[] =
    cellChildren.length === 0
      ? [new Paragraph({ children: [] })]
      : cellChildren[cellChildren.length - 1] instanceof Table
        ? [...cellChildren, new Paragraph({ children: [] })]
        : cellChildren;
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: [w],
    layout: TableLayoutType.FIXED,
    borders: TableBorders.NONE,
    rows: [new TableRow({
      cantSplit: true,
      height: { value: resolveCoverFrameHeightTwips(theme), rule: HeightRule.ATLEAST },
      children: [new TableCell({
        width: { size: w, type: WidthType.DXA },
        verticalAlign,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        borders: { top: NONE_CELL_BORDER, bottom: NONE_CELL_BORDER, left: NONE_CELL_BORDER, right: NONE_CELL_BORDER },
        children: safeChildren,
      })],
    })],
  });
}

function resolvePagePx(theme: ResolvedDocxTheme): { widthPx: number; heightPx: number } {
  const isLand = theme.pageLayout.size.orientation === DocxPageOrientation.LANDSCAPE;
  const w = Number(isLand ? theme.pageLayout.size.height : theme.pageLayout.size.width);
  const h = Number(isLand ? theme.pageLayout.size.width : theme.pageLayout.size.height);
  return { widthPx: Math.max(1, Math.round(w / 15)), heightPx: Math.max(1, Math.round(h / 15)) };
}

function floatingBgRun(type: DecodedDocxImage["type"], data: Uint8Array, width: number, height: number, zIndex: number, name: string): ImageRun {
  return new ImageRun({
    type, data, transformation: { width, height },
    floating: { horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: 0 }, verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: 0 }, behindDocument: true, allowOverlap: true, layoutInCell: false, zIndex, wrap: { type: TextWrappingType.NONE } },
    altText: { name, title: name, description: name },
  });
}

function buildBackgroundParagraph(
  theme: ResolvedDocxTheme, bgImg: DecodedDocxImage | null, overlayMode: CoverOverlayMode,
  overlayPixels: { light: readonly RgbaPixel[]; dark: readonly RgbaPixel[] },
  solidBgHex: string | null, leftStripeHex: string | null, label: string,
  isPreComposited = false
): Paragraph | null {
  const { widthPx, heightPx } = resolvePagePx(theme);
  const runs: ParagraphChild[] = [];
  if (bgImg) {
    runs.push(floatingBgRun(bgImg.type, bgImg.data, widthPx, heightPx, 1, `${label} Background`));
    if (!isPreComposited) {
      if (overlayMode === "light-fade") runs.push(floatingBgRun("png", encodeRgbaRowPng(overlayPixels.light), widthPx, heightPx, 2, `${label} Overlay`));
      else if (overlayMode === "dark-fade") runs.push(floatingBgRun("png", encodeRgbaRowPng(overlayPixels.dark), widthPx, heightPx, 2, `${label} Overlay`));
    }
  } else if (solidBgHex) {
    runs.push(floatingBgRun("png", encodeRgbaRowPng([hexPixel(solidBgHex)]), widthPx, heightPx, 1, `${label} Theme Background`));
  } else if (leftStripeHex) {
    runs.push(floatingBgRun("png", encodeRgbaRowPng([hexPixel(leftStripeHex)]), 23, heightPx, 1, `${label} Accent Stripe`));
  }
  return runs.length > 0
    ? new Paragraph({ spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT }, children: runs })
    : null;
}

function ruleBarParagraph(widthTwips: number, contentWidthTwips: number, color: string, size: number, before: number, after: number): Paragraph {
  return new Paragraph({ spacing: { before, after }, indent: { right: Math.max(0, contentWidthTwips - widthTwips) }, border: { bottom: { style: BorderStyle.SINGLE, size, color, space: 1 } }, children: [] });
}

export function resolveCoverPalette(fm: DocumentFrontmatter, theme: ResolvedDocxTheme, hasCoverImage: boolean): CoverPalette {
  const overlayMode = resolveOverlay(fm.cover_overlay);
  const defaultAccent = fm.theme === "technical" ? "38BDF8" : fm.theme === "minimal" ? "18181B" : "60A5FA";
  const accentColor = normalizeHexColor(fm.accent_color) ?? defaultAccent;
  if (hasCoverImage) {
    return overlayMode === "light-fade" || overlayMode === "none-dark"
      ? { bgColor: null, leftStripeColor: null, accentColor, titleColor: theme.colors.primary, subtitleColor: "334155", recipientColor: "0F172A", authorColor: "1E293B", dateColor: "475569", metaBorderColor: "CBD5E1", overlayMode }
      : { bgColor: null, leftStripeColor: null, accentColor, titleColor: "FFFFFF", subtitleColor: "F8FAFC", recipientColor: "F8FAFC", authorColor: "F8FAFC", dateColor: "F8FAFC", metaBorderColor: "94A3B8", overlayMode };
  }
  if (fm.theme === "minimal") {
    return { bgColor: null, leftStripeColor: theme.colors.primary, accentColor, titleColor: theme.colors.primary, subtitleColor: theme.colors.muted, recipientColor: theme.colors.text, authorColor: theme.colors.text, dateColor: theme.colors.muted, metaBorderColor: theme.colors.border, overlayMode };
  }
  const textColor = fm.theme === "technical" ? "F8FAFC" : "FFFFFF";
  return { bgColor: theme.colors.primary, leftStripeColor: null, accentColor, titleColor: textColor, subtitleColor: textColor, recipientColor: textColor, authorColor: textColor, dateColor: textColor, metaBorderColor: "94A3B8", overlayMode };
}

export function resolveBackCoverPalette(fm: DocumentFrontmatter, theme: ResolvedDocxTheme, hasBackCoverImage: boolean): BackCoverPalette {
  const overlayMode = resolveOverlay(fm.cover_overlay);
  if (hasBackCoverImage && overlayMode !== "light-fade" && overlayMode !== "none-dark") {
    return { bgColor: null, titleColor: "FFFFFF", dividerColor: "E2E8F0", textColor: "F8FAFC", metaColor: "F8FAFC", borderColor: "94A3B8", overlayMode };
  }
  return { bgColor: hasBackCoverImage ? null : theme.colors.bgSubtle, titleColor: theme.colors.primary, dividerColor: theme.colors.accent, textColor: theme.colors.muted, metaColor: theme.colors.muted, borderColor: theme.colors.border, overlayMode };
}

function buildCoverConfidentialParagraph(
  label: string,
  theme: ResolvedDocxTheme,
  color: string,
  afterSpacing: number
): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.RIGHT,
    spacing: { before: 0, after: afterSpacing },
    children: [
      new TextRun({
        text: label,
        font: theme.fonts.heading,
        bold: true,
        size: 17,
        color,
        characterSpacing: 16,
      }),
    ],
  });
}

function buildCoverTopBlock(
  logoImg: DecodedDocxImage | null,
  confidentialLabel: string | null,
  theme: ResolvedDocxTheme,
  color: string
): Paragraph | Table | null {
  if (logoImg && confidentialLabel) {
    const contentWidth = theme.pageLayout.contentWidthTwips;
    const leftWidth = Math.round(contentWidth * 0.6);
    const rightWidth = contentWidth - leftWidth;
    const logoPara = new Paragraph({
      spacing: { before: 0, after: 480 },
      children: [new ImageRun({ type: logoImg.type, data: logoImg.data, transformation: scaleImageDimensions(logoImg.widthPx, logoImg.heightPx, 227, 68), altText: { name: "Logo", title: "Logo", description: "Logo" } })],
    });
    const labelPara = buildCoverConfidentialParagraph(confidentialLabel, theme, color, 480);
    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      columnWidths: [leftWidth, rightWidth],
      layout: TableLayoutType.FIXED,
      borders: TableBorders.NONE,
      rows: [new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            width: { size: leftWidth, type: WidthType.DXA },
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            borders: { top: NONE_CELL_BORDER, bottom: NONE_CELL_BORDER, left: NONE_CELL_BORDER, right: NONE_CELL_BORDER },
            children: [logoPara],
          }),
          new TableCell({
            width: { size: rightWidth, type: WidthType.DXA },
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            borders: { top: NONE_CELL_BORDER, bottom: NONE_CELL_BORDER, left: NONE_CELL_BORDER, right: NONE_CELL_BORDER },
            children: [labelPara],
          }),
        ],
      })],
    });
  }
  if (logoImg) {
    return new Paragraph({ spacing: { before: 0, after: 480 }, children: [new ImageRun({ type: logoImg.type, data: logoImg.data, transformation: scaleImageDimensions(logoImg.widthPx, logoImg.heightPx, 227, 68), altText: { name: "Logo", title: "Logo", description: "Logo" } })] });
  }
  if (confidentialLabel) {
    return buildCoverConfidentialParagraph(confidentialLabel, theme, color, 360);
  }
  return null;
}

export function buildDocxCoverSection(
  fm: DocumentFrontmatter,
  theme: ResolvedDocxTheme,
  assets: Record<string, string> = {},
  preCompositedBackground?: DecodedDocxImage
): ISectionOptions {
  const rawCoverImg = resolveRaster(fm.cover_image, assets);
  const hasImg = rawCoverImg !== null;
  const palette = resolveCoverPalette(fm, theme, hasImg);
  const { widthPx, heightPx } = resolvePagePx(theme);
  const validComposited = normalizeCompositedImage(preCompositedBackground, widthPx, heightPx);
  const useComposited = hasImg && palette.overlayMode !== "none" && palette.overlayMode !== "none-dark" && validComposited !== undefined;
  const coverImg = useComposited ? validComposited : rawCoverImg;
  const children: (Paragraph | Table)[] = [];
  const bgPara = buildBackgroundParagraph(theme, coverImg, palette.overlayMode, { light: LIGHT_FADE_PIXELS, dark: DARK_FADE_PIXELS }, palette.bgColor, palette.leftStripeColor, "Cover", useComposited);

  const logoImg = fm.logo_position === "cover-only" || fm.logo_position === "cover-and-header" ? resolveRaster(fm.logo, assets) : null;
  const confidentialLabel = resolveConfidentialLabel(fm);
  const topBlock = buildCoverTopBlock(logoImg, confidentialLabel, theme, palette.recipientColor);
  if (topBlock) {
    children.push(topBlock);
  }
  if (!hasImg) children.push(ruleBarParagraph(1360, theme.pageLayout.contentWidthTwips, palette.accentColor, 24, 120, 280));
  if (fm.title.trim()) {
    children.push(new Paragraph({
      spacing: { before: 0, after: 200, line: 312 },
      children: fm.title.split(TITLE_BREAK_RE).map((line, i) => new TextRun({ text: line, break: i > 0 ? 1 : undefined, font: theme.fonts.heading, bold: true, size: hasImg ? 44 : 52, color: palette.titleColor })),
    }));
  }
  if (fm.subtitle.trim()) children.push(new Paragraph({ spacing: { before: 0, after: 240 }, children: [new TextRun({ text: fm.subtitle, font: theme.fonts.body, size: 26, color: palette.subtitleColor })] }));
  if (fm.recipient.trim()) children.push(new Paragraph({ spacing: { before: 280, after: 240 }, children: [new TextRun({ text: fm.recipient, font: theme.fonts.body, bold: true, size: 26, color: palette.recipientColor })] }));

  const hasAuthor = fm.author.trim().length > 0;
  const hasDate = fm.date.trim().length > 0;
  if (hasAuthor || hasDate) {
    const metaRuns: ParagraphChild[] = [];
    if (hasAuthor) metaRuns.push(new TextRun({ text: fm.author, font: theme.fonts.body, bold: true, size: 21, color: palette.authorColor }));
    if (hasDate) metaRuns.push(new TextRun({ text: fm.date, break: hasAuthor ? 1 : undefined, font: theme.fonts.body, size: 21, color: palette.dateColor }));
    children.push(new Paragraph({ spacing: { before: 640, after: 0, line: 360 }, border: { top: { style: BorderStyle.SINGLE, size: 6, color: palette.metaBorderColor, space: 12 } }, children: metaRuns }));
  }
  const frameTable = buildCoverFrameTable(theme, children, VerticalAlign.CENTER);
  return { ...buildUnnumberedCoverSectionProperties(theme), children: bgPara ? [bgPara, frameTable] : [frameTable] };
}

export function buildDocxBackCoverSection(
  fm: DocumentFrontmatter,
  theme: ResolvedDocxTheme,
  assets: Record<string, string> = {},
  preCompositedBackground?: DecodedDocxImage
): ISectionOptions {
  const rawBgImg = resolveRaster(fm.back_cover_image, assets);
  const hasImg = rawBgImg !== null;
  const palette = resolveBackCoverPalette(fm, theme, hasImg);
  const { widthPx, heightPx } = resolvePagePx(theme);
  const validComposited = normalizeCompositedImage(preCompositedBackground, widthPx, heightPx);
  const useComposited = hasImg && palette.overlayMode !== "none" && palette.overlayMode !== "none-dark" && validComposited !== undefined;
  const bgImg = useComposited ? validComposited : rawBgImg;
  const children: Paragraph[] = [];
  const bgPara = buildBackgroundParagraph(theme, bgImg, palette.overlayMode, { light: [[255, 255, 255, 209]], dark: [[15, 23, 42, 209]] }, palette.bgColor, null, "Back Cover", useComposited);

  const topBorder = { style: BorderStyle.SINGLE, size: 8, color: palette.borderColor, space: 12 };
  let topUsed = false;
  const title = normalizeSingleLineTitle(fm.title).trim();
  if (title) {
    children.push(new Paragraph({ spacing: { before: 0, after: 140 }, border: { top: topBorder }, children: [new TextRun({ text: title, font: theme.fonts.heading, bold: true, size: 24, color: palette.titleColor })] }));
    children.push(ruleBarParagraph(794, theme.pageLayout.contentWidthTwips, palette.dividerColor, 8, 0, 180));
    topUsed = true;
  }
  if (fm.back_cover_text.trim()) {
    children.push(new Paragraph({
      spacing: { before: 0, after: 220, line: 340 }, border: !topUsed ? { top: topBorder } : undefined,
      children: fm.back_cover_text.split(/\r?\n/).map((line, i) => new TextRun({ text: line, break: i > 0 ? 1 : undefined, font: theme.fonts.body, size: 18, color: palette.textColor })),
    }));
    topUsed = true;
  }
  const hasAuthor = fm.author.trim().length > 0;
  const hasDate = fm.date.trim().length > 0;
  if (hasAuthor || hasDate) {
    const metaRuns: ParagraphChild[] = [];
    if (hasAuthor) metaRuns.push(new TextRun({ text: fm.author, font: theme.fonts.body, size: 17, color: palette.metaColor }));
    if (hasDate) metaRuns.push(new TextRun({ text: "\t", font: theme.fonts.body, size: 17, color: palette.metaColor }), new TextRun({ text: fm.date, font: theme.fonts.body, size: 17, color: palette.metaColor }));
    children.push(new Paragraph({ alignment: AlignmentType.LEFT, spacing: { before: 0, after: 0 }, border: !topUsed ? { top: topBorder } : undefined, tabStops: [{ type: TabStopType.RIGHT, position: theme.pageLayout.contentWidthTwips }], children: metaRuns }));
  }
  const frameTable = buildCoverFrameTable(theme, children, VerticalAlign.BOTTOM);
  return { ...buildUnnumberedCoverSectionProperties(theme, { nextPage: true }), children: bgPara ? [bgPara, frameTable] : [frameTable] };
}
