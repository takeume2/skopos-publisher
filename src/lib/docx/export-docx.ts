import {
  Document,
  Packer,
  PageBreak,
  Paragraph,
  SectionType,
  type FileChild,
  type ISectionOptions,
} from "docx";
import { parseMarkdownDocument } from "@/lib/frontmatter";
import { parseDocumentZones, type DocumentZone } from "@/lib/document-zones";
import {
  hasExplicitDocumentZones,
  resolvePageNumberingConfig,
} from "@/lib/page-numbering";
import type { Locale } from "@/lib/i18n";
import {
  buildDocxNumberingConfig,
  collectFootnoteDefinitions,
  convertMdastToDocxBlocks,
  parseMarkdownToMdast,
  type DocxBodyConversionContext,
} from "./convert-body";
import {
  buildDocxFooter,
  buildDocxHeader,
  buildSectionPageNumbersProperty,
} from "./header-footer";
import {
  buildDocxBackCoverSection,
  buildDocxCoverSection,
  preRenderCoverBackgrounds,
  type CoverBackgroundCompositor,
  type PreRenderedCoverBackgrounds,
} from "./cover";
import { preRenderChartFallbacks, type SvgPngRasterizer } from "./convert-charts";
import { resolveDocxTheme } from "./theme";
import { buildDocxTocBlocks, buildDocxTocSection } from "./toc";

export interface ExportDocxOptions {
  locale?: Locale;
  chartPngFallbacks?: ReadonlyMap<string, Uint8Array>;
  svgToPng?: SvgPngRasterizer;
  coverBackgrounds?: PreRenderedCoverBackgrounds;
  compositeCoverBackground?: CoverBackgroundCompositor;
}

const HAS_CHART_COMMENT_REGEX = /<!--\s*(?:colorbar|pie|donut)\b/i;

function buildFootnoteDefinitionStubs(
  footnoteDefinitions: DocxBodyConversionContext["footnoteDefinitions"]
): string {
  if (footnoteDefinitions.size === 0) return "";
  const stubs: string[] = [];
  for (const id of footnoteDefinitions.keys()) {
    if (id.length === 0 || /[\s[\]]/.test(id)) continue;
    stubs.push(`[^${id}]: _`);
  }
  return stubs.length > 0 ? `\n\n${stubs.join("\n\n")}\n` : "";
}

function buildSectionBlocks(
  markdownSlice: string,
  ctx: DocxBodyConversionContext
): FileChild[] {
  const stubs =
    markdownSlice.trim().length > 0
      ? buildFootnoteDefinitionStubs(ctx.footnoteDefinitions)
      : "";
  const mdast = parseMarkdownToMdast(
    stubs ? `${markdownSlice}${stubs}` : markdownSlice
  );
  return convertMdastToDocxBlocks(mdast, ctx);
}

function startsOnNewPage(block: FileChild | undefined): boolean {
  if (!(block instanceof Paragraph)) return false;
  if (block.options.pageBreakBefore) return true;
  const children = block.options.children;
  return Boolean(
    children && children.length > 0 && children[0] instanceof PageBreak
  );
}

function finalizeSectionChildren(
  blocks: FileChild[],
  tocBlocks: FileChild[] = []
): FileChild[] {
  if (tocBlocks.length === 0) {
    return blocks.length > 0 ? blocks : [new Paragraph({ children: [] })];
  }
  if (blocks.length === 0) {
    return [...tocBlocks];
  }
  if (startsOnNewPage(blocks[0])) {
    return [...tocBlocks, ...blocks];
  }
  return [
    ...tocBlocks,
    new Paragraph({ children: [new PageBreak()] }),
    ...blocks,
  ];
}

/**
 * Builds a `docx` Document instance from Skopos Markdown + client-side assets.
 *
 * - Uses `features: { updateFields: true }` so Word refreshes page fields on open.
 * - Splits into separate Word sections per zone when `<!-- frontmatter -->` /
 *   `<!-- mainmatter -->` / `<!-- backmatter -->` directives are present.
 */
export function buildDocxDocument(
  markdown: string,
  assets: Record<string, string> = {},
  options: ExportDocxOptions = {}
): Document {
  const locale = options.locale ?? "ja";
  const parsed = parseMarkdownDocument(markdown);
  const fm = parsed.frontmatter;
  const theme = resolveDocxTheme(fm, locale);
  const zones = parseDocumentZones(parsed.body);
  const useExplicitZones = hasExplicitDocumentZones(zones);
  const zoneRules = resolvePageNumberingConfig(fm);

  // Pre-collect all footnote definitions from the full document body so references
  // in an earlier zone can resolve definitions placed at the end of the document.
  const fullBodyMdast = parseMarkdownToMdast(parsed.body);
  const footnoteDefinitions = collectFootnoteDefinitions(fullBodyMdast);

  const conversionCtx: DocxBodyConversionContext = {
    theme,
    assets,
    footnoteDefinitions,
    footnotes: {},
    nextFootnoteId: 0,
    nextOrderedListInstance: 0,
    chartPngFallbacks: options.chartPngFallbacks,
  };

  const sections: ISectionOptions[] = [];
  const tocBlocks = buildDocxTocBlocks(fm, theme);

  if (fm.cover) {
    sections.push(buildDocxCoverSection(fm, theme, assets, options.coverBackgrounds?.cover));
  }

  if (useExplicitZones) {
    const activeZones: DocumentZone[] = zones.filter(
      (z) => z.content.trim().length > 0
    );
    const effectiveZones = activeZones.length > 0 ? activeZones : zones;

    effectiveZones.forEach((zoneItem, idx) => {
      const rule = zoneRules[zoneItem.zone];
      const isFirst = idx === 0;
      const blocks = buildSectionBlocks(zoneItem.content, conversionCtx);
      const children = finalizeSectionChildren(
        blocks,
        isFirst ? tocBlocks : []
      );

      sections.push({
        properties: {
          type: sections.length > 0 ? SectionType.NEXT_PAGE : undefined,
          page: {
            size: theme.pageLayout.size,
            margin: theme.pageLayout.margin,
            pageNumbers: buildSectionPageNumbersProperty(rule, isFirst),
          },
        },
        headers: {
          default: buildDocxHeader(fm, theme, {
            zone: zoneItem.zone,
            pageNumberRule: rule,
            isFirstNumberedSection: isFirst,
            assets,
          }),
        },
        footers: {
          default: buildDocxFooter(fm, theme, {
            zone: zoneItem.zone,
            pageNumberRule: rule,
            isFirstNumberedSection: isFirst,
          }),
        },
        children,
      });
    });
  } else {
    const hasStandaloneToc = tocBlocks.length > 0;
    const tocRule = zoneRules.front;
    if (hasStandaloneToc) {
      sections.push(
        buildDocxTocSection(fm, theme, tocRule, {
          nextPage: sections.length > 0,
          tocBlocks,
        })
      );
    }

    const mainRule = zoneRules.main;
    const blocks = convertMdastToDocxBlocks(fullBodyMdast, conversionCtx);
    const children = blocks.length > 0 ? blocks : [new Paragraph({ children: [] })];
    const isFirstNumberedSection = !hasStandaloneToc || tocRule.style === "none";
    sections.push({
      properties: {
        type: sections.length > 0 ? SectionType.NEXT_PAGE : undefined,
        page: {
          size: theme.pageLayout.size,
          margin: theme.pageLayout.margin,
          pageNumbers: buildSectionPageNumbersProperty(mainRule, isFirstNumberedSection),
        },
      },
      headers: {
        default: buildDocxHeader(fm, theme, {
          zone: null,
          pageNumberRule: mainRule,
          isFirstNumberedSection,
          assets,
        }),
      },
      footers: {
        default: buildDocxFooter(fm, theme, {
          zone: null,
          pageNumberRule: mainRule,
          isFirstNumberedSection,
        }),
      },
      children,
    });
  }

  if (fm.back_cover) {
    sections.push(buildDocxBackCoverSection(fm, theme, assets, options.coverBackgrounds?.backCover));
  }

  return new Document({
    title: fm.title || undefined,
    creator: fm.author || "Skopos Publisher",
    features: {
      updateFields: true,
    },
    numbering: buildDocxNumberingConfig(theme),
    footnotes:
      Object.keys(conversionCtx.footnotes).length > 0
        ? conversionCtx.footnotes
        : undefined,
    styles: {
      default: {
        document: {
          run: {
            font: theme.fonts.body,
            size: theme.bodySizeHalfPt,
            color: theme.colors.text,
          },
          paragraph: {
            spacing: {
              line: theme.lineSpacing,
              lineRule: theme.lineRule,
            },
          },
        },
      },
    },
    sections,
  });
}

async function prepareExportOptions(
  markdown: string,
  assets: Record<string, string>,
  options: ExportDocxOptions
): Promise<ExportDocxOptions> {
  const needsCharts = !options.chartPngFallbacks && HAS_CHART_COMMENT_REGEX.test(markdown);
  const needsCoverBg = !options.coverBackgrounds;
  if (!needsCharts && !needsCoverBg) {
    return options;
  }

  const locale = options.locale ?? "ja";
  const parsed = parseMarkdownDocument(markdown);
  const fm = parsed.frontmatter;
  const hasCoverImageToComposite =
    needsCoverBg &&
    fm.cover_overlay !== "none" &&
    ((fm.cover && fm.cover_image.trim().length > 0) ||
      (fm.back_cover && fm.back_cover_image.trim().length > 0));

  if (!needsCharts && !hasCoverImageToComposite) {
    return options;
  }

  const theme = resolveDocxTheme(fm, locale);
  const [chartPngFallbacks, coverBackgrounds] = await Promise.all([
    needsCharts
      ? preRenderChartFallbacks(parseMarkdownToMdast(parsed.body), theme, options.svgToPng)
      : Promise.resolve(options.chartPngFallbacks),
    hasCoverImageToComposite
      ? preRenderCoverBackgrounds(fm, theme, assets, options.compositeCoverBackground)
      : Promise.resolve(options.coverBackgrounds),
  ]);

  return { ...options, chartPngFallbacks, coverBackgrounds };
}

export async function exportMarkdownToDocxBlob(
  markdown: string,
  assets: Record<string, string> = {},
  options: ExportDocxOptions = {}
): Promise<Blob> {
  const prepared = await prepareExportOptions(markdown, assets, options);
  const doc = buildDocxDocument(markdown, assets, prepared);
  return Packer.toBlob(doc);
}

export async function exportMarkdownToDocxBuffer(
  markdown: string,
  assets: Record<string, string> = {},
  options: ExportDocxOptions = {}
): Promise<Buffer> {
  const prepared = await prepareExportOptions(markdown, assets, options);
  const doc = buildDocxDocument(markdown, assets, prepared);
  return Packer.toBuffer(doc);
}
