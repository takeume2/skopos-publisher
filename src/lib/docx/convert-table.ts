import {
  AlignmentType,
  BorderStyle,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  WidthType,
  type ParagraphChild,
} from "docx";
import { COL_WIDTHS_COMMENT_REGEX, resolveTableColumnWidths } from "@/lib/table-col-widths";
import type { DocxBodyConversionContext, InlineRunStyle, MdastNode } from "./convert-body";

export type TableColumnAlignment = "left" | "center" | "right" | null | undefined;

export interface ConvertTableOptions {
  colWidthsSpec?: string | null;
  renderInlineNodes: (nodes: readonly MdastNode[], style: InlineRunStyle) => ParagraphChild[];
}

const PURE_HTML_COMMENTS_REGEX = /^\s*(?:<!--[\s\S]*?-->\s*)+$/;
const PAGEBREAK_COMMENT_REGEX = /<!--\s*pagebreak\s*-->/i;

const AUTO_COL_MIN_RATIO = 0.08;
const AUTO_COL_MAX_RATIO = 0.65;
const AUTO_COL_MAX_RATIO_TWO_COLS = 0.8;
const AUTO_COL_CELL_PADDING_CHARS = 2;
const MINIMAL_HEADER_BOTTOM_BORDER_SIZE = 10; // ~1.2pt (9.6 eighths of a point)

/** Extracts `<!-- col-widths: ... -->` spec from a pure HTML comment node. */
export function extractColWidthsDirectiveSpec(rawHtml: string): string | null {
  if (!PURE_HTML_COMMENTS_REGEX.test(rawHtml) || PAGEBREAK_COMMENT_REGEX.test(rawHtml)) {
    return null;
  }
  const regex = new RegExp(COL_WIDTHS_COMMENT_REGEX.source, COL_WIDTHS_COMMENT_REGEX.flags);
  let lastSpec: string | null = null;
  for (const match of rawHtml.matchAll(regex)) {
    lastSpec = match[1]?.trim() ?? "";
  }
  return lastSpec;
}

function isFullWidthCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** Measures visual text width (full-width = 2, half-width = 1), taking the widest line for multiline text. */
export function measureDisplayWidth(text: string): number {
  if (!text) return 0;
  let maxLineWidth = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const normalized = rawLine.trim().replace(/[ \t]+/g, " ");
    let lineWidth = 0;
    for (const ch of normalized) {
      const cp = ch.codePointAt(0);
      if (
        cp === undefined ||
        cp < 0x20 ||
        (cp >= 0x7f && cp <= 0x9f) ||
        cp === 0x200b ||
        cp === 0xfeff
      ) {
        continue;
      }
      lineWidth += isFullWidthCodePoint(cp) ? 2 : 1;
    }
    if (lineWidth > maxLineWidth) {
      maxLineWidth = lineWidth;
    }
  }
  return maxLineWidth;
}

function extractNodePlainText(node: MdastNode | undefined): string {
  if (!node) return "";
  if (node.type === "break") return "\n";
  if (node.type === "html") {
    const raw = typeof node.value === "string" ? node.value : "";
    return raw.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "");
  }
  if (node.type === "image") {
    return typeof node.alt === "string" ? node.alt : "";
  }
  if (typeof node.value === "string") {
    return node.value;
  }
  if (Array.isArray(node.children)) {
    return node.children.map((child) => extractNodePlainText(child)).join("");
  }
  return "";
}

function clampRatios(
  weights: readonly number[],
  minRatio: number,
  maxRatio: number
): number[] {
  const n = weights.length;
  if (n === 0) return [];
  if (n === 1) return [1];

  const safeWeights = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 1));
  const minWeight = Math.min(...safeWeights);

  let lo = 0;
  let hi = maxRatio / minWeight;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    let sum = 0;
    for (const w of safeWeights) {
      sum += Math.min(maxRatio, Math.max(minRatio, mid * w));
    }
    if (sum < 1) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const scale = (lo + hi) / 2;
  return safeWeights.map((w) => Math.min(maxRatio, Math.max(minRatio, scale * w)));
}

function distributeWeightsToDxa(
  weights: readonly number[],
  totalWidthTwips: number
): number[] | null {
  const colCount = weights.length;
  if (colCount < 1 || !Number.isFinite(totalWidthTwips) || totalWidthTwips <= 0) {
    return null;
  }
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) return null;

  const safeTotal = Math.max(colCount, Math.round(totalWidthTwips));
  const exact = weights.map((w) => (w / totalWeight) * safeTotal);
  const widths = exact.map((v) => Math.max(1, Math.floor(v)));
  let diff = safeTotal - widths.reduce((sum, w) => sum + w, 0);

  if (diff !== 0) {
    const step = diff > 0 ? 1 : -1;
    const ranked = exact
      .map((v, idx) => ({ idx, frac: v - widths[idx] }))
      .sort((a, b) =>
        step > 0 ? b.frac - a.frac || a.idx - b.idx : a.frac - b.frac || b.idx - a.idx
      );
    for (let i = 0; diff !== 0 && i < ranked.length * 2; i++) {
      const idx = ranked[i % ranked.length].idx;
      if (step > 0 || widths[idx] > 1) {
        widths[idx] += step;
        diff -= step;
      }
    }
  }

  return widths;
}

/** Resolves a `col-widths` spec into integer DXA column widths summing to `totalWidthTwips`. */
export function resolveTableColumnWidthsDxa(
  rawSpec: string | null | undefined,
  colCount: number,
  totalWidthTwips: number
): number[] | null {
  if (!rawSpec || !Number.isInteger(colCount) || colCount < 1) return null;
  if (!Number.isFinite(totalWidthTwips) || totalWidthTwips <= 0) return null;

  const percentages = resolveTableColumnWidths(rawSpec, colCount);
  if (!percentages || percentages.length !== colCount) return null;

  return distributeWeightsToDxa(percentages, totalWidthTwips);
}

/** Computes content-proportional DXA column widths from cell display lengths (full-width=2, half-width=1). */
export function computeAutoTableColumnWidthsDxa(
  rows: readonly MdastNode[],
  colCount: number,
  totalWidthTwips: number
): number[] | null {
  if (!Number.isInteger(colCount) || colCount < 1) return null;
  if (!Number.isFinite(totalWidthTwips) || totalWidthTwips <= 0) return null;
  if (colCount === 1) return [Math.max(1, Math.round(totalWidthTwips))];

  const rowCount = Math.max(1, rows.length);
  const colWeights: number[] = [];
  for (let colIndex = 0; colIndex < colCount; colIndex++) {
    let maxWidth = 0;
    let sumWidth = 0;
    for (const row of rows) {
      const rawCells = (row.children ?? []).filter((c) => c.type === "tableCell");
      const width = measureDisplayWidth(extractNodePlainText(rawCells[colIndex]));
      if (width > maxWidth) maxWidth = width;
      sumWidth += width;
    }
    const avgWidth = sumWidth / rowCount;
    const score = maxWidth * 0.6 + avgWidth * 0.4;
    colWeights.push(Math.max(AUTO_COL_CELL_PADDING_CHARS, score + AUTO_COL_CELL_PADDING_CHARS));
  }

  const minRatio = Math.min(AUTO_COL_MIN_RATIO, 0.6 / colCount);
  const baseMax = colCount === 2 ? AUTO_COL_MAX_RATIO_TWO_COLS : AUTO_COL_MAX_RATIO;
  const maxRatio = Math.min(
    1 - (colCount - 1) * minRatio,
    Math.max(1 / colCount, baseMax)
  );
  const ratios = clampRatios(colWeights, minRatio, maxRatio);
  return distributeWeightsToDxa(ratios, totalWidthTwips);
}

export function resolveTableCellAlignment(
  align: TableColumnAlignment
): (typeof AlignmentType)[keyof typeof AlignmentType] {
  if (align === "center") return AlignmentType.CENTER;
  if (align === "right") return AlignmentType.RIGHT;
  return AlignmentType.LEFT;
}

/** Converts a GFM mdast `table` node into a Word `Table` with theme-aware headers, zebra rows, and auto/fixed widths. */
export function convertTableNode(
  node: MdastNode,
  ctx: DocxBodyConversionContext,
  options: ConvertTableOptions
): Table | null {
  const rows = (node.children ?? []).filter((r) => r.type === "tableRow");
  if (rows.length === 0) return null;

  const colCount = rows.reduce((max, row) => {
    const count = (row.children ?? []).filter((c) => c.type === "tableCell").length;
    return Math.max(max, count);
  }, 0);
  if (colCount === 0) return null;

  const dxaWidths =
    resolveTableColumnWidthsDxa(
      options.colWidthsSpec,
      colCount,
      ctx.theme.pageLayout.contentWidthTwips
    ) ??
    computeAutoTableColumnWidthsDxa(
      rows,
      colCount,
      ctx.theme.pageLayout.contentWidthTwips
    );

  const alignList = node.align ?? [];
  const isMinimalTheme = ctx.theme.themeName === "minimal";
  const cellBorder = { style: BorderStyle.SINGLE, size: 4, color: ctx.theme.colors.border };
  const cellBorders = { top: cellBorder, bottom: cellBorder, left: cellBorder, right: cellBorder };
  const headerBorders = isMinimalTheme
    ? {
        ...cellBorders,
        bottom: {
          style: BorderStyle.SINGLE,
          size: MINIMAL_HEADER_BOTTOM_BORDER_SIZE,
          color: ctx.theme.colors.primary,
        },
      }
    : cellBorders;
  const headerShading = {
    type: ShadingType.CLEAR,
    color: "auto",
    fill: isMinimalTheme ? ctx.theme.colors.bgSubtle : ctx.theme.colors.primary,
  };
  const zebraShading = {
    type: ShadingType.CLEAR,
    color: "auto",
    fill: ctx.theme.colors.bgSubtle,
  };

  const tableRows = rows.map((row, rowIndex) => {
    const isHeader = rowIndex === 0;
    const isZebraRow = !isHeader && rowIndex % 2 === 0;
    const rawCells = (row.children ?? []).filter((c) => c.type === "tableCell");
    const cellStyle: InlineRunStyle = {
      font: ctx.theme.fonts.body,
      size: Math.max(16, ctx.theme.bodySizeHalfPt - 1),
      color: isHeader
        ? isMinimalTheme
          ? ctx.theme.colors.primary
          : "FFFFFF"
        : ctx.theme.colors.text,
      bold: isHeader,
    };
    const rowShading = isHeader ? headerShading : isZebraRow ? zebraShading : undefined;
    const rowBorders = isHeader ? headerBorders : cellBorders;

    const rowCells = Array.from({ length: colCount }, (_, colIndex) => {
      const cell = rawCells[colIndex];
      const runs = cell ? options.renderInlineNodes(cell.children ?? [], cellStyle) : [];
      const cellWidthDxa = dxaWidths?.[colIndex];
      return new TableCell({
        width: cellWidthDxa !== undefined ? { size: cellWidthDxa, type: WidthType.DXA } : undefined,
        shading: rowShading,
        borders: rowBorders,
        margins: { top: 80, bottom: 80, left: 120, right: 120 },
        children: [
          new Paragraph({
            alignment: resolveTableCellAlignment(alignList[colIndex]),
            spacing: { after: 0 },
            children: runs,
          }),
        ],
      });
    });

    return new TableRow({
      tableHeader: isHeader ? true : undefined,
      cantSplit: true,
      keepNext: isHeader && rows.length > 1 ? true : undefined,
      children: rowCells,
    });
  });

  if (dxaWidths) {
    const totalWidthDxa = dxaWidths.reduce((sum, w) => sum + w, 0);
    return new Table({
      layout: TableLayoutType.FIXED,
      width: { size: totalWidthDxa, type: WidthType.DXA },
      columnWidths: dxaWidths,
      rows: tableRows,
    });
  }
  return new Table({
    layout: TableLayoutType.AUTOFIT,
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: tableRows,
  });
}
