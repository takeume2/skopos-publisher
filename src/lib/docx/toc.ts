import {
  BorderStyle,
  Paragraph,
  SectionType,
  TableOfContents,
  TextRun,
  type FileChild,
  type ISectionOptions,
} from "docx";
import { getDictionary } from "@/lib/i18n";
import type { ZonePageNumberingRule } from "@/lib/page-numbering";
import type { DocumentFrontmatter, TocDepth } from "@/types/document";
import {
  buildDocxFooter,
  buildDocxHeader,
  buildSectionPageNumbersProperty,
} from "./header-footer";
import type { ResolvedDocxTheme } from "./theme";

/**
 * Normalizes frontmatter `toc_depth` into a supported depth (1..3).
 */
export function resolveDocxTocDepth(rawDepth: unknown): TocDepth {
  if (rawDepth === 1 || rawDepth === 2 || rawDepth === 3) {
    return rawDepth;
  }
  return 3;
}

/**
 * Builds the Word Table of Contents heading + TOC field blocks when `toc: true`.
 *
 * - The TOC heading intentionally omits Word's built-in `Heading` style and `outlineLevel`
 *   so Word (and docx's cached TOC generator) will not list the TOC title inside itself.
 * - No "update fields" note is embedded in the document; that guidance is shown in the UI
 *   completion notice only.
 */
export function buildDocxTocBlocks(
  frontmatter: DocumentFrontmatter,
  theme: ResolvedDocxTheme
): FileChild[] {
  if (!frontmatter.toc) {
    return [];
  }

  const depth = resolveDocxTocDepth(frontmatter.toc_depth);
  const tocHeading = getDictionary(theme.lang).markdown.tocHeading;

  const headingParagraph = new Paragraph({
    spacing: { before: 0, after: 320 },
    keepNext: true,
    border: {
      bottom: {
        style: BorderStyle.SINGLE,
        size: 12, // 1.5pt
        color: theme.colors.primary,
        space: 6,
      },
    },
    children: [
      new TextRun({
        text: tocHeading,
        font: theme.fonts.heading,
        size: 36, // 18pt
        bold: true,
        color: theme.colors.primary,
      }),
    ],
  });

  const tocField = new TableOfContents(tocHeading, {
    hyperlink: true,
    headingStyleRange: `1-${depth}`,
    useAppliedParagraphOutlineLevel: true,
    hideTabAndPageNumbersInWebView: true,
    beginDirty: true,
  });

  return [headingParagraph, tocField];
}

/**
 * Builds an independent TOC section for non-zone documents matching PDF `@page toc`
 * (no running header, standalone frontmatter page number in footer, strict watermark preserved).
 */
export function buildDocxTocSection(
  frontmatter: DocumentFrontmatter,
  theme: ResolvedDocxTheme,
  tocRule: ZonePageNumberingRule,
  options: { nextPage?: boolean; tocBlocks?: FileChild[] } = {}
): ISectionOptions {
  const tocBlocks = options.tocBlocks ?? buildDocxTocBlocks(frontmatter, theme);
  const hfOpts = { zone: "front" as const, pageNumberRule: tocRule, isFirstNumberedSection: true };
  return {
    properties: {
      ...(options.nextPage ? { type: SectionType.NEXT_PAGE } : {}),
      page: {
        size: theme.pageLayout.size,
        margin: theme.pageLayout.margin,
        ...(tocRule.style !== "none" ? { pageNumbers: buildSectionPageNumbersProperty(tocRule, true) } : {}),
      },
    },
    headers: { default: buildDocxHeader(frontmatter, theme, hfOpts) },
    footers: { default: buildDocxFooter(frontmatter, theme, hfOpts) },
    children: tocBlocks.length > 0 ? tocBlocks : [new Paragraph({ children: [] })],
  };
}
