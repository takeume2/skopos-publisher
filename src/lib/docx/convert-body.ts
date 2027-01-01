import {
  AlignmentType,
  BorderStyle,
  ExternalHyperlink,
  FootnoteReferenceRun,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  PageBreak,
  Paragraph,
  ShadingType,
  TextRun,
  type FileChild,
  type INumberingOptions,
  type ParagraphChild,
} from "docx";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import {
  buildDocxImageRun,
  buildUnresolvedImagePlaceholder,
  decodeDocxRasterDataUrl,
  resolveDocxAssetDataUrl,
} from "./assets";
import { resolveDocxHeadingStyle, type ResolvedDocxTheme } from "./theme";
import {
  convertTableNode,
  extractColWidthsDirectiveSpec,
} from "./convert-table";
import {
  buildTextRunsWithBadges, convertCodeBlockNode, inferHeadingHighlightFromBadges, normalizeHeadingHighlightKind,
  tryConsumeDirectiveBlock, tryConvertCalloutBlock,
} from "./convert-blocks";
import { convertChartDirectivesToBlocks } from "./convert-charts";
import {
  buildDisplayMathParagraph,
  buildInlineMathChild,
} from "./convert-math";

export interface MdastNode {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean;
  start?: number | null;
  checked?: boolean | null;
  url?: string;
  title?: string | null;
  alt?: string | null;
  identifier?: string;
  label?: string | null;
  lang?: string | null;
  align?: Array<"left" | "center" | "right" | null>;
  children?: MdastNode[];
}

export interface DocxFootnoteEntry {
  children: Paragraph[];
}

export interface DocxBodyConversionContext {
  theme: ResolvedDocxTheme;
  assets: Record<string, string>;
  footnoteDefinitions: Map<string, MdastNode>;
  linkDefinitions?: Map<string, { url: string; title?: string }>;
  footnotes: Record<number, DocxFootnoteEntry>;
  nextFootnoteId: number;
  nextOrderedListInstance: number;
  chartPngFallbacks?: ReadonlyMap<string, Uint8Array>;
}

export const DOCX_BULLET_NUMBERING_REF = "skopos-bullet-list";
export const DOCX_ORDERED_NUMBERING_REF = "skopos-ordered-list";

const PAGEBREAK_COMMENT_REGEX = /<!--\s*pagebreak\s*-->/i;
const HL_COMMENT_REGEX = /<!--\s*hl:\s*([a-zA-Z0-9_-]+)\s*-->/i;
const PURE_HTML_COMMENT_REGEX = /^\s*<!--[\s\S]*?-->\s*$/;
const NEWPAGE_LINE_REGEX = /^[ \t]*\\newpage[ \t]*$/;
const HTML_BR_REGEX = /^<br\s*\/?>$/i;
const HTML_IMG_REGEX = /<img\b([^>]*?)\/?>/i;
const HTML_ATTR_REGEX =
  /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

const HEADING_LEVEL_MAP: Record<
  1 | 2 | 3 | 4 | 5 | 6,
  (typeof HeadingLevel)[keyof typeof HeadingLevel]
> = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
  4: HeadingLevel.HEADING_4,
  5: HeadingLevel.HEADING_5,
  6: HeadingLevel.HEADING_6,
};

const mdastParser = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ["yaml"])
  .use(remarkGfm)
  .use(remarkMath);

export function parseMarkdownToMdast(markdown: string): MdastNode {
  return mdastParser.parse(markdown) as unknown as MdastNode;
}

export function buildDocxNumberingConfig(
  theme: ResolvedDocxTheme
): INumberingOptions {
  const bullets = ["\u2022", "\u25E6", "\u25AA", "\u2022", "\u25E6", "\u25AA"];
  return {
    config: [
      {
        reference: DOCX_BULLET_NUMBERING_REF,
        levels: bullets.map((bullet, level) => ({
          level,
          format: LevelFormat.BULLET,
          text: bullet,
          alignment: AlignmentType.LEFT,
          style: {
            paragraph: {
              indent: {
                left: 360 * (level + 1),
                hanging: 220,
              },
            },
            run: {
              font: theme.fonts.body,
            },
          },
        })),
      },
      {
        reference: DOCX_ORDERED_NUMBERING_REF,
        levels: [0, 1, 2, 3, 4, 5].map((level) => ({
          level,
          format:
            level % 3 === 0
              ? LevelFormat.DECIMAL
              : level % 3 === 1
                ? LevelFormat.LOWER_LETTER
                : LevelFormat.LOWER_ROMAN,
          text: `%${level + 1}.`,
          alignment: AlignmentType.LEFT,
          style: {
            paragraph: {
              indent: {
                left: 360 * (level + 1),
                hanging: 240,
              },
            },
            run: {
              font: theme.fonts.body,
            },
          },
        })),
      },
    ],
  };
}

export function collectFootnoteDefinitions(
  root: MdastNode,
  target: Map<string, MdastNode> = new Map()
): Map<string, MdastNode> {
  const walk = (node: MdastNode) => {
    if (node.type === "footnoteDefinition" && typeof node.identifier === "string") {
      target.set(node.identifier.toLowerCase(), node);
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        walk(child);
      }
    }
  };
  walk(root);
  return target;
}

export function collectLinkDefinitions(
  tree: MdastNode,
  target: Map<string, { url: string; title?: string }> = new Map()
): Map<string, { url: string; title?: string }> {
  const walk = (node: MdastNode) => {
    if (
      node.type === "definition" &&
      typeof node.identifier === "string" &&
      typeof node.url === "string"
    ) {
      const key = node.identifier.toLowerCase();
      if (!target.has(key)) {
        target.set(key, {
          url: node.url,
          title: typeof node.title === "string" ? node.title : undefined,
        });
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        walk(child);
      }
    }
  };
  walk(tree);
  return target;
}

function isSafeExternalUrl(url: string | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  return /^(?:https?:\/\/|mailto:)/i.test(trimmed);
}

function parseHtmlImgAttributes(html: string): { src: string; alt: string } | null {
  const imgMatch = html.match(HTML_IMG_REGEX);
  if (!imgMatch) return null;
  const attrs = imgMatch[1] ?? "";
  let src = "";
  let alt = "";
  HTML_ATTR_REGEX.lastIndex = 0;
  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = HTML_ATTR_REGEX.exec(attrs)) !== null) {
    const key = attrMatch[1].toLowerCase();
    const val = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
    if (key === "src") src = val;
    else if (key === "alt") alt = val;
  }
  return src ? { src, alt } : null;
}

export interface InlineRunStyle {
  font: string;
  size: number;
  color: string;
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  underline?: boolean;
}

function buildTextRunsFromString(
  text: string,
  style: InlineRunStyle
): TextRun[] {
  if (!text) return [];
  const parts = text.split(/\r?\n/);
  const runs: TextRun[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) {
      runs.push(
        new TextRun({
          break: 1,
          font: style.font,
          size: style.size,
        })
      );
    }
    if (parts[i]) {
      runs.push(
        new TextRun({
          text: parts[i],
          font: style.font,
          size: style.size,
          color: style.color,
          bold: style.bold,
          italics: style.italics,
          strike: style.strike,
          underline: style.underline ? {} : undefined,
        })
      );
    }
  }
  return runs;
}

function registerFootnoteForReference(
  identifier: string,
  ctx: DocxBodyConversionContext
): number | null {
  const def = ctx.footnoteDefinitions.get(identifier.toLowerCase());
  if (!def) return null;

  // Allocate a unique footnote ID per reference so repeated references to the same
  // Markdown footnote (e.g. `A[^1] B[^1]`) produce distinct, valid OOXML w:id values.
  const footnoteId = ++ctx.nextFootnoteId;
  const paragraphs = convertFootnoteDefinitionToParagraphs(def, ctx);
  ctx.footnotes[footnoteId] = {
    children:
      paragraphs.length > 0
        ? paragraphs
        : [
            new Paragraph({
              children: [
                new TextRun({
                  text: "",
                  font: ctx.theme.fonts.body,
                  size: Math.max(16, ctx.theme.bodySizeHalfPt - 3),
                }),
              ],
            }),
          ],
  };
  return footnoteId;
}

function convertFootnoteDefinitionToParagraphs(
  def: MdastNode,
  ctx: DocxBodyConversionContext
): Paragraph[] {
  const footnoteStyle: InlineRunStyle = {
    font: ctx.theme.fonts.body,
    size: Math.max(16, ctx.theme.bodySizeHalfPt - 3),
    color: ctx.theme.colors.text,
  };
  const paragraphs: Paragraph[] = [];
  const children = def.children ?? [];
  for (const child of children) {
    if (child.type === "paragraph") {
      const runs = convertInlineNodes(child.children ?? [], footnoteStyle, ctx, {
        allowFootnotes: false,
      });
      paragraphs.push(
        new Paragraph({
          spacing: { after: 60 },
          children: runs,
        })
      );
    } else if (child.type === "code" && typeof child.value === "string") {
      paragraphs.push(
        new Paragraph({
          children: buildTextRunsFromString(child.value, {
            ...footnoteStyle,
            font: ctx.theme.fonts.mono,
          }),
        })
      );
    } else if (Array.isArray(child.children)) {
      const runs = convertInlineNodes(child.children, footnoteStyle, ctx, {
        allowFootnotes: false,
      });
      if (runs.length > 0) {
        paragraphs.push(new Paragraph({ children: runs }));
      }
    }
  }
  return paragraphs;
}

const JAPANESE_CHAR_REGEX =
  /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF01-\uFF60\uFFE0-\uFFE6\u{20000}-\u{2FA1F}]/u;

function firstCodePointChar(str: string): string {
  const cp = str.codePointAt(0);
  return cp === undefined ? "" : String.fromCodePoint(cp);
}

function lastCodePointChar(str: string): string {
  if (!str) return "";
  const last = str.charCodeAt(str.length - 1);
  if (last >= 0xdc00 && last <= 0xdfff && str.length >= 2) {
    const prev = str.charCodeAt(str.length - 2);
    if (prev >= 0xd800 && prev <= 0xdbff) {
      return str.slice(str.length - 2);
    }
  }
  return str.charAt(str.length - 1);
}

export function isJapaneseChar(ch: string): boolean {
  return ch.length > 0 && JAPANESE_CHAR_REGEX.test(ch);
}

/**
 * Joins soft line breaks inside inline paragraph text:
 * removes the line break with no space when both adjacent characters are Japanese,
 * and inserts a single ASCII space otherwise (e.g. between English words).
 */
export function joinSoftLineBreaks(
  text: string,
  prevChar = "",
  nextChar = ""
): string {
  if (!text || !/[\r\n]/.test(text)) return text;
  const parts = text.split(/[ \t]*\r?\n[ \t]*/);
  let result = parts[0];
  for (let i = 1; i < parts.length; i++) {
    const rightPart = parts[i];
    const leftChar = result.length > 0 ? lastCodePointChar(result) : prevChar;
    let rightChar = "";
    for (let j = i; j < parts.length; j++) {
      if (parts[j].length > 0) {
        rightChar = firstCodePointChar(parts[j]);
        break;
      }
    }
    if (!rightChar) rightChar = nextChar;

    if (
      leftChar &&
      rightChar &&
      !(isJapaneseChar(leftChar) && isJapaneseChar(rightChar)) &&
      !/\s/.test(leftChar) &&
      !/\s/.test(rightChar)
    ) {
      result += " ";
    }
    result += rightPart;
  }
  return result;
}

function getInlineNodeEdgeChar(node: MdastNode, edge: "first" | "last"): string | null {
  switch (node.type) {
    case "text":
    case "inlineCode": {
      if (typeof node.value !== "string" || node.value.length === 0) return null;
      const trimmed = node.value.replace(/[\r\n]/g, "");
      if (!trimmed) return null;
      return edge === "first" ? firstCodePointChar(trimmed) : lastCodePointChar(trimmed);
    }
    case "break":
      return "";
    case "html": {
      const raw = typeof node.value === "string" ? node.value.trim() : "";
      if (!raw || PURE_HTML_COMMENT_REGEX.test(raw)) return null;
      if (HTML_BR_REGEX.test(raw)) return "";
      if (parseHtmlImgAttributes(raw)) return "a";
      return null;
    }
    case "footnoteReference":
      return null;
    case "image":
    case "imageReference":
    case "inlineMath":
      return "a";
    default: {
      if (!Array.isArray(node.children) || node.children.length === 0) return null;
      const start = edge === "first" ? 0 : node.children.length - 1;
      const step = edge === "first" ? 1 : -1;
      for (let i = start; i >= 0 && i < node.children.length; i += step) {
        const ch = getInlineNodeEdgeChar(node.children[i], edge);
        if (ch !== null) return ch;
      }
      return null;
    }
  }
}

function resolveAdjacentInlineChar(
  nodes: readonly MdastNode[],
  index: number,
  direction: -1 | 1
): string {
  const edge = direction === -1 ? "last" : "first";
  for (let i = index + direction; i >= 0 && i < nodes.length; i += direction) {
    const ch = getInlineNodeEdgeChar(nodes[i], edge);
    if (ch !== null) return ch;
  }
  return "";
}

function convertInlineNodes(
  nodes: readonly MdastNode[],
  style: InlineRunStyle,
  ctx: DocxBodyConversionContext,
  options: { allowFootnotes?: boolean } = {}
): ParagraphChild[] {
  const allowFootnotes = options.allowFootnotes ?? true;
  const out: ParagraphChild[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    switch (node.type) {
      case "text": {
        if (typeof node.value === "string" && node.value.length > 0) {
          const normalized = /[\r\n]/.test(node.value)
            ? joinSoftLineBreaks(
                node.value,
                resolveAdjacentInlineChar(nodes, i, -1),
                resolveAdjacentInlineChar(nodes, i, 1)
              )
            : node.value;
          if (normalized.length > 0) {
            out.push(...buildTextRunsWithBadges(normalized, style, buildTextRunsFromString));
          }
        }
        break;
      }
      case "break": {
        out.push(new TextRun({ break: 1, font: style.font, size: style.size }));
        break;
      }
      case "strong": {
        out.push(
          ...convertInlineNodes(
            node.children ?? [],
            { ...style, bold: true },
            ctx,
            options
          )
        );
        break;
      }
      case "emphasis": {
        out.push(
          ...convertInlineNodes(
            node.children ?? [],
            { ...style, italics: true },
            ctx,
            options
          )
        );
        break;
      }
      case "delete": {
        out.push(
          ...convertInlineNodes(
            node.children ?? [],
            { ...style, strike: true },
            ctx,
            options
          )
        );
        break;
      }
      case "inlineCode": {
        if (typeof node.value === "string") {
          out.push(
            new TextRun({
              text: node.value,
              font: ctx.theme.fonts.mono,
              size: Math.max(16, style.size - 1),
              color: style.color,
              shading: {
                type: ShadingType.CLEAR,
                color: "auto",
                fill: ctx.theme.colors.bgSubtle,
              },
            })
          );
        }
        break;
      }
      case "link": {
        const linkRuns = convertInlineNodes(
          node.children ?? [],
          {
            ...style,
            color: ctx.theme.colors.link,
            underline: true,
          },
          ctx,
          options
        );
        const hyperlinkChildren: ParagraphChild[] = [];
        const trailingChildren: ParagraphChild[] = [];
        for (const child of linkRuns) {
          if (child instanceof TextRun || child instanceof ImageRun) {
            hyperlinkChildren.push(child);
          } else {
            trailingChildren.push(child);
          }
        }
        if (isSafeExternalUrl(node.url) && hyperlinkChildren.length > 0) {
          out.push(
            new ExternalHyperlink({
              link: node.url!.trim(),
              children: hyperlinkChildren,
            })
          );
          if (trailingChildren.length > 0) {
            out.push(...trailingChildren);
          }
        } else {
          out.push(...linkRuns);
        }
        break;
      }
      case "linkReference": {
        const def =
          typeof node.identifier === "string"
            ? ctx.linkDefinitions?.get(node.identifier.toLowerCase())
            : undefined;
        const safeUrl = def && isSafeExternalUrl(def.url) ? def.url.trim() : null;
        const children = node.children ?? [];
        if (safeUrl && children.length > 0) {
          const linkRuns = convertInlineNodes(
            children,
            {
              ...style,
              color: ctx.theme.colors.link,
              underline: true,
            },
            ctx,
            options
          );
          const hyperlinkChildren: ParagraphChild[] = [];
          const trailingChildren: ParagraphChild[] = [];
          for (const child of linkRuns) {
            if (child instanceof TextRun || child instanceof ImageRun) {
              hyperlinkChildren.push(child);
            } else {
              trailingChildren.push(child);
            }
          }
          if (hyperlinkChildren.length > 0) {
            out.push(
              new ExternalHyperlink({
                link: safeUrl,
                children: hyperlinkChildren,
              })
            );
            if (trailingChildren.length > 0) {
              out.push(...trailingChildren);
            }
            break;
          }
          if (linkRuns.length > 0) {
            out.push(...linkRuns);
            break;
          }
        }
        if (children.length > 0) {
          out.push(...convertInlineNodes(children, style, ctx, options));
        } else {
          const fallbackLabel = node.label ?? node.identifier ?? "";
          if (fallbackLabel) {
            out.push(...buildTextRunsFromString(`[${fallbackLabel}]`, style));
          }
        }
        break;
      }
      case "footnoteReference": {
        if (allowFootnotes && typeof node.identifier === "string") {
          const id = registerFootnoteForReference(node.identifier, ctx);
          if (id !== null) {
            out.push(new FootnoteReferenceRun(id));
          } else {
            out.push(
              new TextRun({
                text: `[${node.label ?? node.identifier}]`,
                font: style.font,
                size: Math.max(14, style.size - 4),
                superScript: true,
                color: style.color,
              })
            );
          }
        }
        break;
      }
      case "image": {
        const src = typeof node.url === "string" ? node.url : "";
        const resolved = resolveDocxAssetDataUrl(src, ctx.assets);
        const decoded = resolved.dataUrl
          ? decodeDocxRasterDataUrl(resolved.dataUrl)
          : null;
        if (decoded) {
          out.push(
            buildDocxImageRun(
              decoded,
              ctx.theme.pageLayout.contentWidthPx,
              node.alt ?? undefined
            )
          );
        } else {
          const fallbackLabel = resolved.displayName || node.alt || "image";
          out.push(
            new TextRun({
              text: `[Image: ${fallbackLabel}]`,
              font: ctx.theme.fonts.mono,
              size: Math.max(16, style.size - 2),
              color: ctx.theme.colors.muted,
            })
          );
        }
        break;
      }
      case "imageReference": {
        const def =
          typeof node.identifier === "string"
            ? ctx.linkDefinitions?.get(node.identifier.toLowerCase())
            : undefined;
        const src = def ? def.url : "";
        const resolved = src ? resolveDocxAssetDataUrl(src, ctx.assets) : null;
        const decoded = resolved?.dataUrl
          ? decodeDocxRasterDataUrl(resolved.dataUrl)
          : null;
        if (decoded) {
          out.push(
            buildDocxImageRun(
              decoded,
              ctx.theme.pageLayout.contentWidthPx,
              node.alt ?? undefined
            )
          );
        } else {
          const fallbackLabel =
            resolved?.displayName ||
            node.alt ||
            node.label ||
            node.identifier ||
            "image";
          out.push(
            new TextRun({
              text: `[Image: ${fallbackLabel}]`,
              font: ctx.theme.fonts.mono,
              size: Math.max(16, style.size - 2),
              color: ctx.theme.colors.muted,
            })
          );
        }
        break;
      }
      case "inlineMath": {
        const mathChild = buildInlineMathChild(node.value ?? "", style, ctx.theme);
        if (mathChild) {
          out.push(mathChild);
        }
        break;
      }
      case "html": {
        const raw = typeof node.value === "string" ? node.value.trim() : "";
        if (!raw || PURE_HTML_COMMENT_REGEX.test(raw)) {
          break;
        }
        if (HTML_BR_REGEX.test(raw)) {
          out.push(new TextRun({ break: 1, font: style.font, size: style.size }));
          break;
        }
        const imgAttrs = parseHtmlImgAttributes(raw);
        if (imgAttrs) {
          const resolved = resolveDocxAssetDataUrl(imgAttrs.src, ctx.assets);
          const decoded = resolved.dataUrl
            ? decodeDocxRasterDataUrl(resolved.dataUrl)
            : null;
          if (decoded) {
            out.push(
              buildDocxImageRun(
                decoded,
                ctx.theme.pageLayout.contentWidthPx,
                imgAttrs.alt
              )
            );
          } else {
            out.push(
              new TextRun({
                text: `[Image: ${resolved.displayName || imgAttrs.alt || "image"}]`,
                font: ctx.theme.fonts.mono,
                size: Math.max(16, style.size - 2),
                color: ctx.theme.colors.muted,
              })
            );
          }
        }
        break;
      }
      default: {
        if (Array.isArray(node.children)) {
          out.push(...convertInlineNodes(node.children, style, ctx, options));
        } else if (typeof node.value === "string" && node.value) {
          out.push(...buildTextRunsFromString(node.value, style));
        }
        break;
      }
    }
  }

  return out;
}

function extractHeadingHighlightAndCleanChildren(
  children: readonly MdastNode[],
  pendingHighlight: string | null
): { customHighlight: string | null; cleanedChildren: MdastNode[] } {
  let customHighlight = pendingHighlight;
  const cleanedChildren: MdastNode[] = [];

  for (const child of children) {
    if (child.type === "html" && typeof child.value === "string") {
      const hlMatch = child.value.match(HL_COMMENT_REGEX);
      if (hlMatch) {
        customHighlight = hlMatch[1].toLowerCase();
        continue;
      }
      if (PURE_HTML_COMMENT_REGEX.test(child.value)) {
        continue;
      }
    }
    cleanedChildren.push(child);
  }

  return { customHighlight, cleanedChildren };
}

function convertHeadingNode(
  node: MdastNode,
  ctx: DocxBodyConversionContext,
  pendingHighlight: string | null
): Paragraph {
  const rawDepth = typeof node.depth === "number" ? node.depth : 1;
  const level = Math.max(1, Math.min(6, Math.trunc(rawDepth))) as
    | 1
    | 2
    | 3
    | 4
    | 5
    | 6;

  const { customHighlight, cleanedChildren } =
    extractHeadingHighlightAndCleanChildren(
      node.children ?? [],
      pendingHighlight
    );
  const resolvedHighlight =
    normalizeHeadingHighlightKind(customHighlight) ??
    (level <= 3 ? inferHeadingHighlightFromBadges(cleanedChildren) : null);
  const spec = resolveDocxHeadingStyle(level, ctx.theme, resolvedHighlight);

  const headingStyle: InlineRunStyle = {
    font: ctx.theme.fonts.heading,
    size: spec.sizeHalfPt,
    color: spec.color,
    bold: true,
  };

  const runs = convertInlineNodes(cleanedChildren, headingStyle, ctx);

  const border: Record<string, unknown> = {};
  if (spec.leftBorder) border.left = spec.leftBorder;
  if (spec.bottomBorder) border.bottom = spec.bottomBorder;

  return new Paragraph({
    heading: HEADING_LEVEL_MAP[level],
    keepNext: true,
    spacing: {
      before: spec.spaceBeforeTwips,
      after: spec.spaceAfterTwips,
      line: ctx.theme.lineSpacing,
      lineRule: ctx.theme.lineRule,
    },
    shading: spec.shading,
    border: Object.keys(border).length > 0 ? border : undefined,
    children: runs,
  });
}

function splitParagraphByPageBreaks(children: readonly MdastNode[]): Array<
  | { kind: "pagebreak" }
  | { kind: "nodes"; nodes: MdastNode[] }
> {
  const segments: Array<
    { kind: "pagebreak" } | { kind: "nodes"; nodes: MdastNode[] }
  > = [];
  let current: MdastNode[] = [];

  const flushCurrent = () => {
    const meaningful = current.filter(
      (n) => !(n.type === "text" && (!n.value || n.value.trim() === ""))
    );
    if (meaningful.length > 0) {
      segments.push({ kind: "nodes", nodes: current });
    }
    current = [];
  };

  for (const child of children) {
    if (
      child.type === "html" &&
      typeof child.value === "string" &&
      PAGEBREAK_COMMENT_REGEX.test(child.value)
    ) {
      flushCurrent();
      segments.push({ kind: "pagebreak" });
      continue;
    }

    if (child.type === "text" && typeof child.value === "string") {
      const lines = child.value.split(/\r?\n/);
      if (lines.some((line) => NEWPAGE_LINE_REGEX.test(line))) {
        let bufferLines: string[] = [];
        const flushLines = () => {
          const joined = bufferLines.join("\n").trim();
          if (joined) {
            current.push({ ...child, value: joined });
          }
          bufferLines = [];
        };
        for (const line of lines) {
          if (NEWPAGE_LINE_REGEX.test(line)) {
            flushLines();
            flushCurrent();
            segments.push({ kind: "pagebreak" });
          } else {
            bufferLines.push(line);
          }
        }
        flushLines();
        continue;
      }
    }

    current.push(child);
  }

  flushCurrent();
  return segments;
}

function tryBuildStandaloneImageBlock(
  nodes: readonly MdastNode[],
  ctx: DocxBodyConversionContext
): FileChild | null {
  const nonEmpty = nodes.filter(
    (n) => !(n.type === "text" && (!n.value || n.value.trim() === ""))
  );
  if (nonEmpty.length !== 1) return null;

  const only = nonEmpty[0];
  let src = "";
  let alt = "";

  if (only.type === "image") {
    src = typeof only.url === "string" ? only.url : "";
    alt = typeof only.alt === "string" ? only.alt : "";
  } else if (only.type === "imageReference") {
    const def =
      typeof only.identifier === "string"
        ? ctx.linkDefinitions?.get(only.identifier.toLowerCase())
        : undefined;
    if (!def) return null;
    src = def.url;
    alt = typeof only.alt === "string" ? only.alt : "";
  } else if (only.type === "html" && typeof only.value === "string") {
    const parsed = parseHtmlImgAttributes(only.value);
    if (!parsed) return null;
    src = parsed.src;
    alt = parsed.alt;
  } else {
    return null;
  }

  const resolved = resolveDocxAssetDataUrl(src, ctx.assets);
  const decoded = resolved.dataUrl
    ? decodeDocxRasterDataUrl(resolved.dataUrl)
    : null;

  if (decoded) {
    return new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 160 },
      children: [
        buildDocxImageRun(
          decoded,
          ctx.theme.pageLayout.contentWidthPx,
          alt || resolved.displayName
        ),
      ],
    });
  }

  return buildUnresolvedImagePlaceholder(
    resolved.displayName,
    alt,
    ctx.theme
  );
}

function convertParagraphNode(
  node: MdastNode,
  ctx: DocxBodyConversionContext,
  extra: {
    indentLeftTwips?: number;
    leftBorderColor?: string;
    shadingFill?: string;
    textColor?: string;
    prefixText?: string;
  } = {}
): FileChild[] {
  const segments = splitParagraphByPageBreaks(node.children ?? []);
  const results: FileChild[] = [];

  const bodyStyle: InlineRunStyle = {
    font: ctx.theme.fonts.body,
    size: ctx.theme.bodySizeHalfPt,
    color: extra.textColor ?? ctx.theme.colors.text,
  };

  for (const seg of segments) {
    if (seg.kind === "pagebreak") {
      results.push(
        new Paragraph({
          children: [new PageBreak()],
        })
      );
      continue;
    }

    if (!extra.prefixText && !extra.leftBorderColor) {
      const standaloneImage = tryBuildStandaloneImageBlock(seg.nodes, ctx);
      if (standaloneImage) {
        results.push(standaloneImage);
        continue;
      }
    }

    const runs: ParagraphChild[] = [];
    if (extra.prefixText) {
      runs.push(
        new TextRun({
          text: extra.prefixText,
          font: bodyStyle.font,
          size: bodyStyle.size,
          color: bodyStyle.color,
        })
      );
    }
    runs.push(...convertInlineNodes(seg.nodes, bodyStyle, ctx));
    if (runs.length === 0) continue;

    results.push(
      new Paragraph({
        spacing: {
          after: 120,
          line: ctx.theme.lineSpacing,
          lineRule: ctx.theme.lineRule,
        },
        indent: extra.indentLeftTwips
          ? { left: extra.indentLeftTwips }
          : undefined,
        border: extra.leftBorderColor
          ? {
              left: {
                style: BorderStyle.SINGLE,
                size: 18,
                color: extra.leftBorderColor,
                space: 10,
              },
            }
          : undefined,
        shading: extra.shadingFill
          ? {
              type: ShadingType.CLEAR,
              color: "auto",
              fill: extra.shadingFill,
            }
          : undefined,
        children: runs,
      })
    );
  }

  return results;
}

function convertListNode(
  node: MdastNode,
  ctx: DocxBodyConversionContext,
  depth = 0,
  inheritedOrderedInstance?: number
): FileChild[] {
  const ordered = Boolean(node.ordered);
  const clampedDepth = Math.min(5, Math.max(0, depth));
  const reference = ordered
    ? DOCX_ORDERED_NUMBERING_REF
    : DOCX_BULLET_NUMBERING_REF;
  const orderedInstance = ordered
    ? (inheritedOrderedInstance ?? ++ctx.nextOrderedListInstance)
    : undefined;
  const bodyStyle: InlineRunStyle = {
    font: ctx.theme.fonts.body,
    size: ctx.theme.bodySizeHalfPt,
    color: ctx.theme.colors.text,
  };

  const results: FileChild[] = [];
  for (const item of node.children ?? []) {
    if (item.type !== "listItem") continue;
    const isTaskItem = typeof item.checked === "boolean";
    const taskPrefix =
      item.checked === true
        ? "\u2611 "
        : item.checked === false
          ? "\u2610 "
          : "";

    let emittedFirstParagraph = false;
    let pendingColWidthsSpec: string | null = null;
    for (const child of item.children ?? []) {
      const colWidthsSpec = getColWidthsFromHtmlNode(child);
      if (colWidthsSpec !== null) {
        pendingColWidthsSpec = colWidthsSpec;
        continue;
      }
      if (child.type === "paragraph") {
        const runs: ParagraphChild[] = [];
        if (!emittedFirstParagraph && taskPrefix) {
          runs.push(
            new TextRun({
              text: taskPrefix,
              font: bodyStyle.font,
              size: bodyStyle.size,
              color: bodyStyle.color,
            })
          );
        }
        runs.push(...convertInlineNodes(child.children ?? [], bodyStyle, ctx));
        const useNumbering = !emittedFirstParagraph && !isTaskItem;
        results.push(
          new Paragraph({
            numbering: useNumbering
              ? orderedInstance !== undefined
                ? { reference, level: clampedDepth, instance: orderedInstance }
                : { reference, level: clampedDepth }
              : undefined,
            indent: !useNumbering
              ? { left: 360 * (clampedDepth + 1) }
              : undefined,
            spacing: {
              after: 60,
              line: ctx.theme.lineSpacing,
              lineRule: ctx.theme.lineRule,
            },
            children: runs,
          })
        );
        emittedFirstParagraph = true;
      } else if (child.type === "list") {
        results.push(
          ...convertListNode(
            child,
            ctx,
            depth + 1,
            child.ordered ? orderedInstance : undefined
          )
        );
      } else {
        results.push(
          ...convertBlockNode(child, ctx, null, pendingColWidthsSpec)
        );
      }
      pendingColWidthsSpec = null;
    }
  }

  return results;
}

function getColWidthsFromHtmlNode(node: MdastNode): string | null {
  return node.type === "html" && typeof node.value === "string"
    ? extractColWidthsDirectiveSpec(node.value)
    : null;
}

function convertBlockNode(
  node: MdastNode,
  ctx: DocxBodyConversionContext,
  pendingHighlight: string | null,
  pendingColWidthsSpec: string | null = null
): FileChild[] {
  switch (node.type) {
    case "yaml":
    case "footnoteDefinition":
    case "definition":
      return [];
    case "heading":
      return [convertHeadingNode(node, ctx, pendingHighlight)];
    case "paragraph":
      return convertParagraphNode(node, ctx);
    case "list":
      return convertListNode(node, ctx, 0);
    case "blockquote": {
      const callout = tryConvertCalloutBlock(node, ctx, {
        renderInlineNodes: (inlineNodes, style) => convertInlineNodes(inlineNodes, style, ctx),
        renderBlocks: (blockNodes) => convertBlockList(blockNodes, ctx),
      });
      if (callout) return [callout];
      const out: FileChild[] = [];
      let nestedColWidthsSpec: string | null = null;
      for (const child of node.children ?? []) {
        const colWidthsSpec = getColWidthsFromHtmlNode(child);
        if (colWidthsSpec !== null) {
          nestedColWidthsSpec = colWidthsSpec;
          continue;
        }
        if (child.type === "paragraph") {
          out.push(
            ...convertParagraphNode(child, ctx, {
              indentLeftTwips: 360,
              leftBorderColor: ctx.theme.colors.accent,
              shadingFill: ctx.theme.colors.bgSubtle,
              textColor: ctx.theme.colors.muted,
            })
          );
        } else {
          out.push(
            ...convertBlockNode(child, ctx, null, nestedColWidthsSpec)
          );
        }
        nestedColWidthsSpec = null;
      }
      return out;
    }
    case "code":
      return convertCodeBlockNode(node, ctx);
    case "math": {
      const mathParagraph = buildDisplayMathParagraph(node.value ?? "", ctx.theme);
      return mathParagraph ? [mathParagraph] : [];
    }
    case "thematicBreak":
      return [
        new Paragraph({
          spacing: { before: 160, after: 160 },
          border: {
            bottom: {
              style: BorderStyle.SINGLE,
              size: 6,
              color: ctx.theme.colors.border,
              space: 4,
            },
          },
          children: [],
        }),
      ];
    case "table": {
      const table = convertTableNode(node, ctx, {
        colWidthsSpec: pendingColWidthsSpec,
        renderInlineNodes: (inlineNodes, style) =>
          convertInlineNodes(inlineNodes, style, ctx),
      });
      return table ? [table] : [];
    }
    case "html": {
      const raw = typeof node.value === "string" ? node.value.trim() : "";
      if (!raw) return [];
      const chartBlocks = convertChartDirectivesToBlocks(raw, ctx);
      if (chartBlocks !== null) {
        if (PAGEBREAK_COMMENT_REGEX.test(raw)) {
          return [...chartBlocks, new Paragraph({ children: [new PageBreak()] })];
        }
        return chartBlocks;
      }
      if (PAGEBREAK_COMMENT_REGEX.test(raw)) {
        return [new Paragraph({ children: [new PageBreak()] })];
      }
      if (PURE_HTML_COMMENT_REGEX.test(raw)) {
        return [];
      }
      const imgAttrs = parseHtmlImgAttributes(raw);
      if (imgAttrs) {
        const resolved = resolveDocxAssetDataUrl(imgAttrs.src, ctx.assets);
        const decoded = resolved.dataUrl
          ? decodeDocxRasterDataUrl(resolved.dataUrl)
          : null;
        if (decoded) {
          return [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 120, after: 160 },
              children: [
                buildDocxImageRun(
                  decoded,
                  ctx.theme.pageLayout.contentWidthPx,
                  imgAttrs.alt || resolved.displayName
                ),
              ],
            }),
          ];
        }
        return [
          buildUnresolvedImagePlaceholder(
            resolved.displayName,
            imgAttrs.alt,
            ctx.theme
          ),
        ];
      }
      return [];
    }
    default:
      return [];
  }
}

function convertBlockList(children: readonly MdastNode[], ctx: DocxBodyConversionContext): FileChild[] {
  const blocks: FileChild[] = [];
  let pendingHighlight: string | null = null;
  let pendingColWidthsSpec: string | null = null;
  const callbacks = {
    renderInlineNodes: (nodes: readonly MdastNode[], style: InlineRunStyle) => convertInlineNodes(nodes, style, ctx),
    renderBlocks: (nodes: readonly MdastNode[]) => convertBlockList(nodes, ctx),
  };

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const special = tryConsumeDirectiveBlock(children, i, ctx, callbacks);
    if (special) {
      blocks.push(...special.blocks);
      i = special.nextIndex;
      pendingHighlight = null;
      pendingColWidthsSpec = null;
      continue;
    }
    if (child.type === "html" && typeof child.value === "string") {
      const hlMatch = child.value.match(HL_COMMENT_REGEX);
      if (hlMatch && PURE_HTML_COMMENT_REGEX.test(child.value)) {
        pendingHighlight = hlMatch[1].toLowerCase();
        pendingColWidthsSpec = null;
        continue;
      }
    }
    const colWidthsSpec = getColWidthsFromHtmlNode(child);
    if (colWidthsSpec !== null) {
      pendingColWidthsSpec = colWidthsSpec;
      pendingHighlight = null;
      continue;
    }

    blocks.push(
      ...convertBlockNode(child, ctx, pendingHighlight, pendingColWidthsSpec)
    );
    pendingHighlight = null;
    pendingColWidthsSpec = null;
  }

  return blocks;
}

export function convertMdastToDocxBlocks(
  root: MdastNode,
  ctx: DocxBodyConversionContext
): FileChild[] {
  return convertBlockList(root.children ?? [], ctx);
}
