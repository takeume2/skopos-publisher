import {
  AlignmentType,
  BorderStyle,
  Footer,
  Header,
  ImageRun,
  NumberFormat,
  PageNumber,
  Paragraph,
  SectionType,
  TabStopType,
  TextRun,
  type IPageNumberTypeAttributes,
  type ISectionOptions,
  type ParagraphChild,
  type VerticalAlignSection,
} from "docx";
import { TextWatermark } from "docx/watermarks";
import type { DocumentFrontmatter, PageNumberStyle } from "@/types/document";
import type { DocumentZoneKind } from "@/lib/document-zones";
import type { ZonePageNumberingRule } from "@/lib/page-numbering";
import { decodeDocxRasterDataUrl, resolveDocxAssetDataUrl, scaleImageDimensions } from "./assets";
import type { DocxPageLayout, ResolvedDocxTheme } from "./theme";

export type DocxPageNumberFormat =
  (typeof NumberFormat)[keyof typeof NumberFormat];

export interface SectionHeaderFooterOptions {
  /** Zone kind when the document uses explicit zones, or null for single-zone documents. */
  zone: DocumentZoneKind | null;
  /** Resolved page numbering rule for this section. */
  pageNumberRule: ZonePageNumberingRule;
  /** Whether this section is the very first numbered section (so start should be applied even in continue mode). */
  isFirstNumberedSection?: boolean;
  /** Client-side assets map for optional header logo embedding. */
  assets?: Record<string, string>;
}

const PAGE_TOKEN_REGEX = /(\{page\}|\{pages\})/g;

export function normalizeSingleLineTitle(title: string): string {
  return title
    .replace(
      /([A-Za-z0-9])\s*(?:\\n|\r?\n|<br\s*\/?>)\s*([A-Za-z0-9])/gi,
      "$1 $2"
    )
    .replace(/\s*(?:\\n|\r?\n|<br\s*\/?>)\s*/gi, "");
}

export function mapPageNumberStyleToDocxFormat(
  style: PageNumberStyle
): DocxPageNumberFormat {
  switch (style) {
    case "lower-roman":
      return NumberFormat.LOWER_ROMAN;
    case "upper-roman":
      return NumberFormat.UPPER_ROMAN;
    case "decimal":
    default:
      return NumberFormat.DECIMAL;
  }
}

export function stripPageNumberTokens(template: string): string {
  if (!template) return "";
  return template
    .replace(/\s*\/\s*\{pages\}|\{pages\}\s*\/\s*/g, "")
    .replaceAll("{page}", "")
    .replaceAll("{pages}", "")
    .replace(/^\s*[-|/·•]+\s*|\s*[-|/·•]+\s*$/g, "")
    .trim();
}

export function expandStaticMarginVariables(
  template: string,
  frontmatter: DocumentFrontmatter
): string {
  if (!template) return "";
  return template
    .replaceAll("{title}", normalizeSingleLineTitle(frontmatter.title))
    .replaceAll("{author}", frontmatter.author)
    .replaceAll("{recipient}", frontmatter.recipient)
    .replaceAll("{date}", frontmatter.date);
}

export function resolveConfidentialLabel(
  frontmatter: DocumentFrontmatter
): string | null {
  if (
    frontmatter.confidential_mode !== "standard" &&
    frontmatter.confidential_mode !== "strict"
  ) {
    return null;
  }
  return frontmatter.confidential_label.trim() || "CONFIDENTIAL";
}

const STRICT_WATERMARK_COLOR = "64748B";
const STRICT_WATERMARK_OPACITY = 0.14;
const WATERMARK_LETTER_SPACING_EM = 0.08;

function estimateWatermarkCharEm(char: string): number {
  if (/\s/.test(char)) return 0.35;
  if (/[\u3000-\u9FFF\uF900-\uFAFF\uFF01-\uFF60]/.test(char)) return 1.05;
  if (/[ilI1.,:;!|'`"]/.test(char)) return 0.45;
  if (/[A-Z0-9MW@#%&]/.test(char)) return 0.78;
  return 0.62;
}

function toTwipsNumber(
  value: number | string | undefined,
  fallbackTwips: number
): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallbackTwips;
}

export function computeWatermarkDimensions(
  text: string,
  pageLayout: DocxPageLayout
): { widthPt: number; heightPt: number } {
  const pageWidthPt = toTwipsNumber(pageLayout.size.width, 11906) / 20;
  const pageHeightPt = toTwipsNumber(pageLayout.size.height, 16838) / 20;
  const shorterSidePt = Math.min(pageWidthPt, pageHeightPt);
  const maxWidthPt = Math.min(540, Math.max(320, Math.round(shorterSidePt * 0.92)));

  const chars = Array.from(text);
  const charSum = chars.reduce((sum, ch) => sum + estimateWatermarkCharEm(ch), 0);
  const gapSum = Math.max(0, chars.length - 1) * WATERMARK_LETTER_SPACING_EM;
  const effectiveAspect = Math.max(1.2, charSum + gapSum);

  const heightPt = Math.min(96, Math.max(28, maxWidthPt / effectiveAspect));
  const widthPt = Math.min(maxWidthPt, heightPt * effectiveAspect);

  return {
    widthPt: Math.round(widthPt * 100) / 100,
    heightPt: Math.round(heightPt * 100) / 100,
  };
}

export function buildStrictWatermark(
  frontmatter: DocumentFrontmatter,
  theme: ResolvedDocxTheme
): TextWatermark | null {
  if (frontmatter.confidential_mode !== "strict") {
    return null;
  }
  const rawLabel = resolveConfidentialLabel(frontmatter) ?? "CONFIDENTIAL";
  const text = rawLabel.replace(/\r?\n/g, " ").trim() || "CONFIDENTIAL";
  const { widthPt, heightPt } = computeWatermarkDimensions(text, theme.pageLayout);

  return new TextWatermark({
    text,
    font: theme.fonts.heading,
    bold: true,
    color: STRICT_WATERMARK_COLOR,
    opacity: STRICT_WATERMARK_OPACITY,
    layout: "diagonal",
    width: widthPt,
    height: heightPt,
  });
}

/**
 * Expands a margin template into docx TextRun children.
 * `{page}` becomes `PageNumber.CURRENT` (PAGE field) and `{pages}` ALWAYS becomes
 * `PageNumber.TOTAL_PAGES_IN_SECTION` (SECTIONPAGES field) so cover/backcover sections
 * never pollute the page denominator.
 */
export function buildMarginTemplateRuns(
  template: string,
  frontmatter: DocumentFrontmatter,
  theme: ResolvedDocxTheme,
  options: {
    suppressPageNumber?: boolean;
    pagePrefix?: string;
    confidentialLabel?: string | null;
    confidentialPosition?: "prefix" | "suffix";
  } = {}
): ParagraphChild[] {
  const effectiveTemplate = options.suppressPageNumber
    ? stripPageNumberTokens(template)
    : template;

  const expanded = expandStaticMarginVariables(effectiveTemplate, frontmatter);
  const confLabel = options.confidentialLabel ?? null;
  const runStyle = {
    font: theme.fonts.body,
    size: 17, // 8.5pt
    color: theme.colors.muted,
  };
  if (!expanded.trim()) {
    return confLabel ? [new TextRun({ ...runStyle, text: confLabel })] : [];
  }
  const confPos = options.confidentialPosition ?? "prefix";
  const prefixText = confLabel && confPos === "prefix" ? `${confLabel} | ` : "";
  const suffixText = confLabel && confPos === "suffix" ? ` | ${confLabel}` : "";
  const trimmedExpanded = confLabel ? expanded.trim() : expanded;

  const runs: ParagraphChild[] = [];
  const prefix = options.pagePrefix ?? "";
  let lastIndex = 0;
  PAGE_TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  let prependedPrefix = false;

  while ((match = PAGE_TOKEN_REGEX.exec(trimmedExpanded)) !== null) {
    if (match.index > lastIndex || (prefixText && !prependedPrefix)) {
      runs.push(
        new TextRun({
          ...runStyle,
          text: `${!prependedPrefix ? prefixText : ""}${trimmedExpanded.slice(lastIndex, match.index)}`,
        })
      );
      prependedPrefix = true;
    }

    const token = match[1];
    if (token === "{page}") {
      if (prefix) {
        runs.push(new TextRun({ ...runStyle, text: prefix }));
      }
      runs.push(
        new TextRun({
          ...runStyle,
          children: [PageNumber.CURRENT],
        })
      );
    } else if (token === "{pages}") {
      runs.push(
        new TextRun({
          ...runStyle,
          children: [PageNumber.TOTAL_PAGES_IN_SECTION],
        })
      );
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < trimmedExpanded.length || suffixText) {
    runs.push(
      new TextRun({
        ...runStyle,
        text: `${!prependedPrefix ? prefixText : ""}${trimmedExpanded.slice(lastIndex)}${suffixText}`,
      })
    );
  }

  return runs;
}

function buildTwoColumnMarginParagraph(
  leftRuns: ParagraphChild[],
  rightRuns: ParagraphChild[],
  theme: ResolvedDocxTheme,
  position: "header" | "footer",
  centerRuns: ParagraphChild[] = [],
  trailingRuns: ParagraphChild[] = []
): Paragraph {
  const children: ParagraphChild[] = [];
  if (leftRuns.length > 0) {
    children.push(...leftRuns);
  }
  if (centerRuns.length > 0) {
    children.push(
      new TextRun({ font: theme.fonts.body, size: 17, color: theme.colors.muted, text: "\t" }),
      ...centerRuns
    );
  }
  if (rightRuns.length > 0) {
    children.push(
      new TextRun({
        font: theme.fonts.body,
        size: 17,
        color: theme.colors.muted,
        text: "\t",
      })
    );
    children.push(...rightRuns);
  }

  const hasVisibleContent = children.length > 0;
  if (trailingRuns.length > 0) {
    children.push(...trailingRuns);
  }

  const borderSpec = hasVisibleContent
    ? {
        style: BorderStyle.SINGLE,
        size: 4,
        color: theme.colors.border,
        space: 4,
      }
    : undefined;

  return new Paragraph({
    alignment: AlignmentType.LEFT,
    tabStops: [
      ...(centerRuns.length > 0
        ? [{ type: TabStopType.CENTER, position: Math.round(theme.pageLayout.contentWidthTwips / 2) }]
        : []),
      {
        type: TabStopType.RIGHT,
        position: theme.pageLayout.contentWidthTwips,
      },
    ],
    border:
      position === "header"
        ? { bottom: borderSpec }
        : { top: borderSpec },
    children,
  });
}

export function buildSectionPageNumbersProperty(
  rule: ZonePageNumberingRule,
  isFirstNumberedSection = false
): IPageNumberTypeAttributes {
  const formatType = mapPageNumberStyleToDocxFormat(rule.style);
  const shouldSetStart =
    rule.startMode === "restart" || isFirstNumberedSection;

  if (shouldSetStart) {
    return {
      start: rule.start,
      formatType,
    };
  }
  return {
    formatType,
  };
}

export function buildDocxHeader(
  frontmatter: DocumentFrontmatter,
  theme: ResolvedDocxTheme,
  options: SectionHeaderFooterOptions
): Header {
  const suppressPageNumber = options.pageNumberRule.style === "none";
  const pagePrefix = options.pageNumberRule.prefix;
  const strictWatermark = buildStrictWatermark(frontmatter, theme);

  // Frontmatter zone omits running headers (matching paged-css.ts @page frontmatter),
  // while preserving the strict diagonal watermark when confidential_mode is "strict".
  if (options.zone === "front") {
    return new Header({
      children: [
        new Paragraph({
          children: strictWatermark ? [strictWatermark] : [],
        }),
      ],
    });
  }

  const confidentialLabel = resolveConfidentialLabel(frontmatter);

  const leftRuns = buildMarginTemplateRuns(
    frontmatter.header_left,
    frontmatter,
    theme,
    { suppressPageNumber, pagePrefix }
  );
  const rightRuns = buildMarginTemplateRuns(
    frontmatter.header_right,
    frontmatter,
    theme,
    {
      suppressPageNumber,
      pagePrefix,
      confidentialLabel,
      confidentialPosition: "prefix",
    }
  );

  const centerRuns: ParagraphChild[] = [];
  if (
    options.assets &&
    frontmatter.logo.trim() &&
    (frontmatter.logo_position === "header-only" || frontmatter.logo_position === "cover-and-header")
  ) {
    const { dataUrl } = resolveDocxAssetDataUrl(frontmatter.logo, options.assets);
    const decoded = dataUrl ? decodeDocxRasterDataUrl(dataUrl) : null;
    if (decoded) {
      centerRuns.push(
        new ImageRun({
          type: decoded.type,
          data: decoded.data,
          transformation: scaleImageDimensions(decoded.widthPx, decoded.heightPx, 106, 30),
          altText: { name: "Logo", title: "Logo", description: "Logo" },
        })
      );
    }
  }

  return new Header({
    children: [
      buildTwoColumnMarginParagraph(
        leftRuns,
        rightRuns,
        theme,
        "header",
        centerRuns,
        strictWatermark ? [strictWatermark] : []
      ),
    ],
  });
}

export function buildDocxFooter(
  frontmatter: DocumentFrontmatter,
  theme: ResolvedDocxTheme,
  options: SectionHeaderFooterOptions
): Footer {
  const rule = options.pageNumberRule;
  const suppressPageNumber = rule.style === "none";
  const pagePrefix = rule.prefix;

  // Frontmatter zone: standalone page number without denominator (no right-footer template)
  if (options.zone === "front") {
    if (suppressPageNumber) {
      return new Footer({ children: [new Paragraph({ children: [] })] });
    }
    const pageRuns = buildMarginTemplateRuns("{page}", frontmatter, theme, {
      suppressPageNumber: false,
      pagePrefix,
    });
    return new Footer({
      children: [
        new Paragraph({
          alignment: AlignmentType.RIGHT,
          children: pageRuns,
        }),
      ],
    });
  }

  const confidentialLabel = resolveConfidentialLabel(frontmatter);

  const leftRuns = buildMarginTemplateRuns(
    frontmatter.footer_left,
    frontmatter,
    theme,
    {
      suppressPageNumber,
      pagePrefix,
      confidentialLabel,
      confidentialPosition: "suffix",
    }
  );
  const rightRuns = buildMarginTemplateRuns(
    frontmatter.footer_right,
    frontmatter,
    theme,
    { suppressPageNumber, pagePrefix }
  );

  return new Footer({
    children: [
      buildTwoColumnMarginParagraph(leftRuns, rightRuns, theme, "footer"),
    ],
  });
}

/**
 * Helper foundation for cover/backcover sections (Phase 1 groundwork for #99):
 * no headers, no footers, and no page numbering.
 */
export function buildUnnumberedCoverSectionProperties(
  theme: ResolvedDocxTheme,
  options: { nextPage?: boolean; verticalAlign?: (typeof VerticalAlignSection)[keyof typeof VerticalAlignSection] } = {}
): Pick<ISectionOptions, "properties" | "headers" | "footers"> {
  return {
    properties: {
      ...(options.nextPage ? { type: SectionType.NEXT_PAGE } : {}),
      ...(options.verticalAlign ? { verticalAlign: options.verticalAlign } : {}),
      page: {
        size: theme.pageLayout.size,
        margin: theme.pageLayout.margin,
      },
    },
    headers: {
      default: new Header({ children: [new Paragraph({ children: [] })] }),
    },
    footers: {
      default: new Footer({ children: [new Paragraph({ children: [] })] }),
    },
  };
}
