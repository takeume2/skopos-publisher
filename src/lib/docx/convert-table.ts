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

  const totalPercent = percentages.reduce((sum, p) => sum + p, 0);
  if (!Number.isFinite(totalPercent) || totalPercent <= 0) return null;

  const safeTotal = Math.max(colCount, Math.round(totalWidthTwips));
  const exact = percentages.map((pct) => (pct / totalPercent) * safeTotal);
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

export function resolveTableCellAlignment(
  align: TableColumnAlignment
): (typeof AlignmentType)[keyof typeof AlignmentType] {
  if (align === "center") return AlignmentType.CENTER;
  if (align === "right") return AlignmentType.RIGHT;
  return AlignmentType.LEFT;
}

/** Converts a GFM mdast `table` node into a Word `Table` with optional fixed `col-widths` and repeating header row. */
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

  const dxaWidths = resolveTableColumnWidthsDxa(
    options.colWidthsSpec,
    colCount,
    ctx.theme.pageLayout.contentWidthTwips
  );
  const alignList = node.align ?? [];
  const cellBorder = { style: BorderStyle.SINGLE, size: 4, color: ctx.theme.colors.border };
  const cellBorders = { top: cellBorder, bottom: cellBorder, left: cellBorder, right: cellBorder };
  const headerShading = { type: ShadingType.CLEAR, color: "auto", fill: ctx.theme.colors.bgSubtle };

  const tableRows = rows.map((row, rowIndex) => {
    const isHeader = rowIndex === 0;
    const rawCells = (row.children ?? []).filter((c) => c.type === "tableCell");
    const cellStyle: InlineRunStyle = {
      font: ctx.theme.fonts.body,
      size: Math.max(16, ctx.theme.bodySizeHalfPt - 1),
      color: isHeader ? ctx.theme.colors.primary : ctx.theme.colors.text,
      bold: isHeader,
    };

    const rowCells = Array.from({ length: colCount }, (_, colIndex) => {
      const cell = rawCells[colIndex];
      const runs = cell ? options.renderInlineNodes(cell.children ?? [], cellStyle) : [];
      const cellWidthDxa = dxaWidths?.[colIndex];
      return new TableCell({
        width: cellWidthDxa !== undefined ? { size: cellWidthDxa, type: WidthType.DXA } : undefined,
        shading: isHeader ? headerShading : undefined,
        borders: cellBorders,
        margins: { top: 80, bottom: 80, left: 120, right: 120 },
        children: [new Paragraph({ alignment: resolveTableCellAlignment(alignList[colIndex]), spacing: { after: 0 }, children: runs })],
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
    return new Table({ layout: TableLayoutType.FIXED, width: { size: totalWidthDxa, type: WidthType.DXA }, columnWidths: dxaWidths, rows: tableRows });
  }
  return new Table({ layout: TableLayoutType.AUTOFIT, width: { size: 100, type: WidthType.PERCENTAGE }, rows: tableRows });
}
