import {
  BorderStyle, HeadingLevel, LineRuleType, PageBreak, Paragraph, ShadingType, Table, TableCell,
  TableLayoutType, TableRow, TextRun, WidthType, type FileChild, type ParagraphChild,
} from "docx";
import { parseCardColumnsAttr, parseCardItem, resolveCardColumns, type CardColumns, type ParsedCardItem } from "@/lib/cards";
import { mixHexWithWhite, normalizeHexColor, type ResolvedDocxTheme } from "./theme";
import type { DocxBodyConversionContext, InlineRunStyle, MdastNode } from "./convert-body";

export type DocxCalloutType = "note" | "warning" | "tip" | "important" | "caution" | "summary" | "success";
export interface BlockRenderCallbacks {
  renderInlineNodes: (nodes: readonly MdastNode[], style: InlineRunStyle) => ParagraphChild[];
  renderBlocks: (nodes: readonly MdastNode[]) => FileChild[];
}
interface BadgeEntry { label: string; fill: string; color: string; hl?: string }

const HEADING_HL_ALIASES: Record<string, string> = {
  critical: "critical", danger: "critical", high: "high", medium: "medium", warning: "medium",
  low: "low", success: "low", info: "info", scoping: "scoping", neutral: "neutral", primary: "primary", accent: "accent", none: "none",
};
const BADGE_ROWS: ReadonlyArray<readonly [string, string, string | undefined, readonly string[]]> = [
  ["9F1239", "FFFFFF", "critical", ["Critical", "緊急"]], ["EA580C", "FFFFFF", "high", ["High", "高"]], ["D97706", "FFFFFF", "medium", ["Medium", "中"]], ["16A34A", "FFFFFF", "low", ["Low", "低"]],
  ["2563EB", "FFFFFF", "info", ["Info", "参考"]], ["7C3AED", "FFFFFF", "scoping", ["Scoping"]], ["0284C7", "FFFFFF", "info", ["Active"]], ["64748B", "FFFFFF", "neutral", ["Draft"]],
  ["059669", "FFFFFF", "low", ["Final"]], ["334155", "FFFFFF", "neutral", ["Closed"]], ["DC2626", "FFFFFF", undefined, ["Open", "未対応"]], ["CA8A04", "FFFFFF", undefined, ["In Progress", "対応中"]],
  ["1D4ED8", "FFFFFF", undefined, ["Awaiting Retest", "再テスト待ち"]], ["15803D", "FFFFFF", undefined, ["Fixed", "修正済み"]], ["65A30D", "FFFFFF", undefined, ["Partially Fixed", "部分的に修正"]],
  ["6B7280", "FFFFFF", undefined, ["Risk Accepted", "リスク受容"]], ["F1F5F9", "475569", undefined, ["Not Retested", "再テスト未実施"]],
];
const BADGE_MAP = new Map<string, BadgeEntry>(BADGE_ROWS.flatMap(([fill, color, hl, labels]) => labels.map((label) => [label.toLowerCase(), { label, fill, color, hl }] as const)));
const BADGE_REGEX_SOURCE = `::((?:[^:\\r\\n](?:[^:\\r\\n]|:(?!:))*?)?)::|:(${[...BADGE_MAP.keys()].sort((a, b) => b.length - a.length).join("|")}):`;
const CALLOUT_MARKER_REGEX = /^\[!(NOTE|WARNING|TIP|IMPORTANT|CAUTION|SUMMARY|ABSTRACT|SUCCESS)\](?=[ \t\r\n]|$)/i;
const HTML_BR_REGEX = /^<br\s*\/?>$/i;
const PURE_COMMENT_REGEX = /^\s*<!--[\s\S]*?-->\s*$/;
const CARDS_START_REGEX = /^\s*<!--\s*cards(?:\s*(?::\s*|\s+cols\s*=\s*)(\d+))?\s*-->\s*$/i;
const CARDS_END_REGEX = /^\s*<!--\s*\/cards\s*-->\s*$/i;
const CHAPTER_START_REGEX = /^\s*<!--\s*chapter\s*-->\s*$/i;
const CHAPTER_END_REGEX = /^\s*<!--\s*\/chapter\s*-->\s*$/i;
const CALLOUT_STYLES: Record<DocxCalloutType, readonly [string, string, string, string]> = {
  note: ["NOTE", "3B82F6", "EFF6FF", "1D4ED8"], warning: ["WARNING", "D97706", "FFFBEB", "B45309"], tip: ["TIP", "0D9488", "F0FDFA", "0F766E"],
  important: ["IMPORTANT", "7C3AED", "F5F3FF", "6D28D9"], caution: ["CAUTION", "DC2626", "FEF2F2", "991B1B"], summary: ["SUMMARY", "0891B2", "ECFEFF", "155E75"], success: ["SUCCESS", "16A34A", "F0FDF4", "15803D"],
};
const CARD_ACCENTS: Record<string, readonly [string, string, string]> = {
  critical: ["9F1239", "FFF1F2", "9F1239"], high: ["EA580C", "FFF7ED", "EA580C"], medium: ["D97706", "FFFBEB", "D97706"], warning: ["D97706", "FFFBEB", "D97706"],
  low: ["16A34A", "F0FDF4", "16A34A"], success: ["16A34A", "F0FDF4", "16A34A"], info: ["2563EB", "EFF6FF", "2563EB"], neutral: ["64748B", "F8FAFC", "334155"],
};
const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: "auto" } as const;
const NO_BORDERS = { top: NO_BORDER, right: NO_BORDER, bottom: NO_BORDER, left: NO_BORDER } as const;
const shade = (fill: string) => ({ type: ShadingType.CLEAR, color: "auto", fill });
const solidBorder = (size: number, color: string) => ({ style: BorderStyle.SINGLE, size, color });

function resolveBadgeMatch(match: RegExpExecArray): BadgeEntry | null {
  if (match[1] !== undefined) {
    const label = match[1].trim();
    return label ? { label, fill: "E2E8F0", color: "334155" } : null;
  }
  return match[2] ? (BADGE_MAP.get(match[2].toLowerCase()) ?? null) : null;
}

export const normalizeHeadingHighlightKind = (raw: string | null | undefined): string | null =>
  raw ? (HEADING_HL_ALIASES[raw.trim().toLowerCase()] ?? null) : null;

export function buildTextRunsWithBadges(
  text: string, style: InlineRunStyle, buildPlainRuns: (plain: string, runStyle: InlineRunStyle) => TextRun[]
): TextRun[] {
  if (!text) return [];
  const regex = new RegExp(BADGE_REGEX_SOURCE, "gi");
  const runs: TextRun[] = [];
  let lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = regex.exec(text)) !== null; ) {
    const badge = resolveBadgeMatch(m);
    if (!badge) continue;
    if (m.index > lastIndex) runs.push(...buildPlainRuns(text.slice(lastIndex, m.index), style));
    runs.push(new TextRun({ text: ` ${badge.label} `, font: style.font, size: Math.max(15, style.size - 2), color: badge.color, bold: true, shading: shade(badge.fill) }));
    lastIndex = m.index + m[0].length;
  }
  if (lastIndex === 0) return buildPlainRuns(text, style);
  if (lastIndex < text.length) runs.push(...buildPlainRuns(text.slice(lastIndex), style));
  return runs;
}

export function inferHeadingHighlightFromBadges(nodes: readonly MdastNode[]): string | null {
  for (const node of nodes) {
    if (node.type === "inlineCode" || node.type === "code") continue;
    if (node.type === "text" && typeof node.value === "string") {
      const regex = new RegExp(BADGE_REGEX_SOURCE, "gi");
      for (let m: RegExpExecArray | null; (m = regex.exec(node.value)) !== null; ) { const hl = resolveBadgeMatch(m)?.hl; if (hl) return hl; }
    } else if (Array.isArray(node.children)) { const nested = inferHeadingHighlightFromBadges(node.children); if (nested) return nested; }
  }
  return null;
}

function trimEdgeSpaces(nodes: MdastNode[]): MdastNode[] {
  const out = nodes.slice();
  for (const [isStart, re] of [[true, /^[ \t]+/], [false, /[ \t]+$/]] as const) {
    while (out.length > 0 && out[isStart ? 0 : out.length - 1].type === "text") {
      const i = isStart ? 0 : out.length - 1;
      const t = (out[i].value ?? "").replace(re, "");
      if (!t) { if (isStart) out.shift(); else out.pop(); } else { out[i] = { ...out[i], value: t }; break; }
    }
  }
  return out;
}

export function tryConvertCalloutBlock(node: MdastNode, ctx: DocxBodyConversionContext, callbacks: BlockRenderCallbacks): Table | null {
  const children = node.children ?? [];
  const firstP = children[0];
  const firstChild = firstP?.type === "paragraph" ? firstP.children?.[0] : undefined;
  const markerMatch = firstChild?.type === "text" && typeof firstChild.value === "string" ? firstChild.value.match(CALLOUT_MARKER_REGEX) : null;
  if (!firstP || !firstChild?.value || !markerMatch) return null;
  const rawType = markerMatch[1].toLowerCase();
  const [defaultLabel, borderHex, fillHex, titleHex] = CALLOUT_STYLES[rawType === "abstract" ? "summary" : (rawType as DocxCalloutType)];
  const afterMarker = firstChild.value.slice(markerMatch[0].length);
  const remaining: MdastNode[] = [...(afterMarker ? [{ type: "text", value: afterMarker }] : []), ...(firstP.children?.slice(1) ?? [])];
  const rawTitle: MdastNode[] = [];
  const bodyFirstP: MdastNode[] = [];
  let inBody = false;
  for (const child of remaining) {
    if (inBody) { bodyFirstP.push(child); continue; }
    if (child.type === "break" || (child.type === "html" && HTML_BR_REGEX.test((child.value ?? "").trim()))) { inBody = true; continue; }
    const nl = child.type === "text" && typeof child.value === "string" ? child.value.match(/\r?\n/) : null;
    if (nl && typeof nl.index === "number") {
      if (nl.index > 0) rawTitle.push({ type: "text", value: child.value!.slice(0, nl.index) });
      const after = child.value!.slice(nl.index + nl[0].length);
      if (after) bodyFirstP.push({ type: "text", value: after });
      inBody = true;
    } else rawTitle.push(child);
  }
  if (bodyFirstP[0]?.type === "text" && typeof bodyFirstP[0].value === "string") {
    const cleaned = bodyFirstP[0].value.replace(/^\r?\n/, "");
    if (cleaned) bodyFirstP[0] = { type: "text", value: cleaned }; else bodyFirstP.shift();
  }
  const titleNodes = trimEdgeSpaces(rawTitle);
  const titleStyle: InlineRunStyle = { font: ctx.theme.fonts.heading, size: Math.max(16, ctx.theme.bodySizeHalfPt - 2), color: titleHex, bold: true };
  const titleRuns = titleNodes.length > 0 ? callbacks.renderInlineNodes(titleNodes, titleStyle) : [new TextRun({ text: defaultLabel, font: titleStyle.font, size: titleStyle.size, color: titleStyle.color, bold: true })];
  const bodyMdast: MdastNode[] = [...(bodyFirstP.length > 0 ? [{ type: "paragraph", children: bodyFirstP }] : []), ...children.slice(1)];
  const bodyBlocks = (bodyMdast.length > 0 ? callbacks.renderBlocks(bodyMdast) : []).filter((block): block is Paragraph | Table => block instanceof Paragraph || block instanceof Table);
  const cellChildren: (Paragraph | Table)[] = [new Paragraph({ keepNext: bodyBlocks.length > 0 ? true : undefined, spacing: { after: bodyBlocks.length > 0 ? 80 : 0, line: ctx.theme.lineSpacing, lineRule: ctx.theme.lineRule }, children: titleRuns }), ...bodyBlocks];
  if (!(cellChildren[cellChildren.length - 1] instanceof Paragraph)) cellChildren.push(new Paragraph({ spacing: { after: 0 }, children: [] }));
  const width = ctx.theme.pageLayout.contentWidthTwips;
  return new Table({ layout: TableLayoutType.FIXED, width: { size: width, type: WidthType.DXA }, columnWidths: [width], rows: [new TableRow({ cantSplit: true, children: [new TableCell({ width: { size: width, type: WidthType.DXA }, shading: shade(fillHex), borders: { ...NO_BORDERS, left: solidBorder(24, borderHex) }, margins: { top: 120, bottom: 120, left: 180, right: 160 }, children: cellChildren })] })] });
}

export const parseCardsStartComment = (rawHtml: string): { cols: CardColumns | null } | null => {
  const m = rawHtml.match(CARDS_START_REGEX);
  return m ? { cols: parseCardColumnsAttr(m[1]) } : null;
};
const extractMdastText = (node: MdastNode): string =>
  node.type === "break" ? " " : typeof node.value === "string" ? node.value : (node.children ?? []).map(extractMdastText).join("");

function resolveCardVisualStyle(card: ParsedCardItem, theme: ResolvedDocxTheme) {
  const customHex = normalizeHexColor(card.customColor ?? undefined);
  if (customHex) return { border: customHex, borderSize: 24, fill: mixHexWithWhite(customHex, 0.08), value: customHex };
  if (card.accentKind === "none") return { border: theme.colors.border, borderSize: 4, fill: theme.colors.bgSubtle, value: theme.colors.primary };
  if (card.accentKind === "primary" || card.accentKind === "accent") { const c = card.accentKind === "primary" ? theme.colors.primary : theme.colors.accent; return { border: c, borderSize: 24, fill: mixHexWithWhite(c, 0.08), value: c }; }
  const p = card.accentKind ? CARD_ACCENTS[card.accentKind] : undefined;
  return p ? { border: p[0], fill: p[1], value: p[2], borderSize: 24 } : { border: theme.colors.primary, borderSize: 24, fill: theme.colors.bgSubtle, value: theme.colors.primary };
}

export function convertCardsBlock(nodes: readonly MdastNode[], explicitCols: CardColumns | null, ctx: DocxBodyConversionContext): Table | null {
  const cards = nodes.flatMap((n) => n.type === "list" ? (n.children ?? []).flatMap((li) => { const p = li.type === "listItem" ? parseCardItem(extractMdastText(li)) : null; return p ? [p] : []; }) : []);
  if (cards.length === 0) return null;
  const cols = resolveCardColumns(cards.length, explicitCols);
  const totalWidth = ctx.theme.pageLayout.contentWidthTwips;
  const baseWidth = Math.floor(totalWidth / cols);
  const colWidths = Array.from({ length: cols }, (_, i) => baseWidth + (i < totalWidth - baseWidth * cols ? 1 : 0));
  const thin = solidBorder(4, ctx.theme.colors.border);
  const smallSize = Math.max(14, ctx.theme.bodySizeHalfPt - 4);
  const valueSize = Math.max(24, Math.round(ctx.theme.bodySizeHalfPt * 1.45));
  const rows = Array.from({ length: Math.ceil(cards.length / cols) }, (_, rowIdx) => new TableRow({
    cantSplit: true,
    children: Array.from({ length: cols }, (_, colIdx) => {
      const card = cards[rowIdx * cols + colIdx];
      if (!card) return new TableCell({ width: { size: colWidths[colIdx], type: WidthType.DXA }, borders: NO_BORDERS, children: [new Paragraph({ children: [] })] });
      const v = resolveCardVisualStyle(card, ctx.theme);
      const cellParagraphs: Paragraph[] = [
        ...(card.label ? [new Paragraph({ spacing: { after: card.value || card.note ? 40 : 0 }, children: [new TextRun({ text: card.label, font: ctx.theme.fonts.heading, size: smallSize, color: ctx.theme.colors.muted, bold: true })] })] : []),
        ...(card.value ? [new Paragraph({ spacing: { after: card.note ? 40 : 0 }, children: [new TextRun({ text: card.value, font: ctx.theme.fonts.heading, size: valueSize, color: v.value, bold: true })] })] : []),
        ...(card.note ? [new Paragraph({ spacing: { after: 0 }, children: [new TextRun({ text: card.note, font: ctx.theme.fonts.body, size: smallSize, color: ctx.theme.colors.muted })] })] : []),
      ];
      return new TableCell({ width: { size: colWidths[colIdx], type: WidthType.DXA }, shading: shade(v.fill), borders: { top: thin, right: thin, bottom: thin, left: solidBorder(v.borderSize, v.border) }, margins: { top: 100, bottom: 100, left: 140, right: 120 }, children: cellParagraphs.length > 0 ? cellParagraphs : [new Paragraph({ children: [] })] });
    }),
  }));
  return new Table({ layout: TableLayoutType.FIXED, width: { size: totalWidth, type: WidthType.DXA }, columnWidths: colWidths, rows });
}

export function convertChapterCoverBlock(
  headingNode: MdastNode, leadNodes: readonly MdastNode[], ctx: DocxBodyConversionContext, callbacks: BlockRenderCallbacks, hasFollowingBlocks: boolean
): FileChild[] {
  const titleStyle: InlineRunStyle = { font: ctx.theme.fonts.heading, size: Math.max(48, Math.round(ctx.theme.bodySizeHalfPt * 2.4)), color: ctx.theme.colors.primary, bold: true };
  const leadStyle: InlineRunStyle = { font: ctx.theme.fonts.body, size: Math.max(20, ctx.theme.bodySizeHalfPt + 3), color: ctx.theme.colors.muted };
  const blocks: FileChild[] = [
    new Paragraph({ pageBreakBefore: true, keepNext: true, spacing: { before: 0, after: 2400, line: 20, lineRule: LineRuleType.EXACT }, children: [] }),
    new Paragraph({ heading: HeadingLevel.HEADING_1, keepNext: leadNodes.length > 0 ? true : undefined, spacing: { before: 0, after: 280, line: Math.round(ctx.theme.lineSpacing * 0.85), lineRule: ctx.theme.lineRule }, border: { left: { ...solidBorder(36, ctx.theme.colors.accent), space: 14 } }, children: callbacks.renderInlineNodes(headingNode.children ?? [], titleStyle) }),
    ...leadNodes.flatMap((lead) => lead.type === "paragraph"
      ? [new Paragraph({ indent: { left: 240 }, spacing: { after: 140, line: ctx.theme.lineSpacing, lineRule: ctx.theme.lineRule }, children: callbacks.renderInlineNodes(lead.children ?? [], leadStyle) })]
      : callbacks.renderBlocks([lead])),
  ];
  if (hasFollowingBlocks) blocks.push(new Paragraph({ children: [new PageBreak()] }));
  return blocks;
}

function findDirectiveEnd(children: readonly MdastNode[], from: number, limit: number, endRe: RegExp, startRe: RegExp): number {
  for (let j = from; j < limit; j++) {
    const v = children[j].type === "html" ? (children[j].value ?? "") : "";
    if (endRe.test(v)) return j;
    if (startRe.test(v)) break;
  }
  return -1;
}

export function tryConsumeDirectiveBlock(
  children: readonly MdastNode[], index: number, ctx: DocxBodyConversionContext, callbacks: BlockRenderCallbacks
): { blocks: FileChild[]; nextIndex: number } | null {
  const child = children[index];
  if (child?.type !== "html" || typeof child.value !== "string") return null;
  const cardsStart = parseCardsStartComment(child.value);
  if (cardsStart) {
    const endIdx = findDirectiveEnd(children, index + 1, children.length, CARDS_END_REGEX, CARDS_START_REGEX);
    const slice = endIdx !== -1 ? children.slice(index + 1, endIdx) : children[index + 1]?.type === "list" ? [children[index + 1]] : [];
    const table = slice.length > 0 ? convertCardsBlock(slice, cardsStart.cols, ctx) : null;
    return { blocks: table ? [table] : [], nextIndex: endIdx !== -1 ? endIdx : slice.length > 0 ? index + 1 : index };
  }
  if (CARDS_END_REGEX.test(child.value) || CHAPTER_END_REGEX.test(child.value)) return { blocks: [], nextIndex: index };
  if (CHAPTER_START_REGEX.test(child.value)) {
    const heading = children[index + 1];
    if (heading?.type !== "heading" || heading.depth !== 1) return { blocks: [], nextIndex: index };
    const endIdx = findDirectiveEnd(children, index + 2, Math.min(children.length, index + 14), CHAPTER_END_REGEX, CHAPTER_START_REGEX);
    const leadNodes = endIdx !== -1 ? children.slice(index + 2, endIdx) : children[index + 2]?.type === "paragraph" ? [children[index + 2]] : [];
    const nextIndex = endIdx !== -1 ? endIdx : index + 1 + leadNodes.length;
    const hasFollowing = children.slice(nextIndex + 1).some((n) => n.type !== "yaml" && n.type !== "footnoteDefinition" && n.type !== "definition" && !(n.type === "html" && PURE_COMMENT_REGEX.test(n.value ?? "")));
    return { blocks: convertChapterCoverBlock(heading, leadNodes, ctx, callbacks, hasFollowing), nextIndex };
  }
  return null;
}

export function parseCodeBlockHeader(rawLang: string | null | undefined): {
  langLabel: string | null;
  filename: string | null;
} {
  const trimmed = typeof rawLang === "string" ? rawLang.trim() : "";
  if (!trimmed) return { langLabel: null, filename: null };
  const colonIdx = trimmed.indexOf(":");
  const lang = (colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed).trim();
  const filename = (colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : "").trim();
  return {
    langLabel: lang ? lang.toUpperCase() : null,
    filename: filename || null,
  };
}

export function resolveCodeBlockFontSizeHalfPt(bodySizeHalfPt: number): number {
  const safeBody = Number.isFinite(bodySizeHalfPt) && bodySizeHalfPt > 0 ? bodySizeHalfPt : 20;
  return Math.max(12, Math.round(safeBody * 0.85));
}

function buildCodeTextRuns(text: string, style: InlineRunStyle): TextRun[] {
  if (!text) return [];
  const parts = text.split(/\r?\n/);
  const runs: TextRun[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) runs.push(new TextRun({ break: 1, font: style.font, size: style.size }));
    if (parts[i]) runs.push(new TextRun({ text: parts[i], font: style.font, size: style.size, color: style.color }));
  }
  return runs;
}

export function convertCodeBlockNode(node: MdastNode, ctx: DocxBodyConversionContext): Paragraph[] {
  const codeText = typeof node.value === "string" ? node.value : "";
  const codeSizeHalfPt = resolveCodeBlockFontSizeHalfPt(ctx.theme.bodySizeHalfPt);
  const codeStyle: InlineRunStyle = { font: ctx.theme.fonts.mono, size: codeSizeHalfPt, color: ctx.theme.colors.text };
  const boxBorder = { ...solidBorder(4, ctx.theme.colors.border), space: 6 };
  const { langLabel, filename } = parseCodeBlockHeader(node.lang);
  const hasHeader = Boolean(langLabel || filename);
  const paragraphs: Paragraph[] = [];

  if (hasHeader) {
    const headerSizeHalfPt = Math.max(12, Math.round(ctx.theme.bodySizeHalfPt * 0.75));
    const headerRuns: TextRun[] = [];
    if (langLabel) {
      headerRuns.push(new TextRun({ text: langLabel, font: ctx.theme.fonts.mono, size: headerSizeHalfPt, color: "334155", bold: true }));
    }
    if (filename) {
      headerRuns.push(new TextRun({ text: langLabel ? `  ${filename}` : filename, font: ctx.theme.fonts.mono, size: headerSizeHalfPt, color: ctx.theme.colors.muted }));
    }
    paragraphs.push(
      new Paragraph({
        keepNext: true,
        spacing: { before: 100, after: 0, line: Math.round(headerSizeHalfPt * 10 * 1.3), lineRule: LineRuleType.AT_LEAST },
        shading: shade("E2E8F0"),
        border: { top: boxBorder, right: boxBorder, bottom: { ...solidBorder(4, ctx.theme.colors.border), space: 4 }, left: boxBorder },
        children: headerRuns,
      })
    );
  }

  paragraphs.push(
    new Paragraph({
      spacing: { before: hasHeader ? 0 : 100, after: 140, line: Math.round(codeSizeHalfPt * 10 * 1.4), lineRule: LineRuleType.AT_LEAST },
      shading: shade(ctx.theme.colors.bgSubtle),
      border: hasHeader
        ? { right: boxBorder, bottom: boxBorder, left: boxBorder }
        : { top: boxBorder, right: boxBorder, bottom: boxBorder, left: boxBorder },
      children: buildCodeTextRuns(codeText, codeStyle),
    })
  );

  return paragraphs;
}
