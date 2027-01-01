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
  collectLinkDefinitions,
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
import {
  isConvertibleDocxImageDataUrl,
  rasterizeAssetToPngDataUrl,
} from "./assets";
import { preRenderChartFallbacks, type SvgPngRasterizer } from "./convert-charts";
import { resolveDocxTheme } from "./theme";
import { buildDocxTocBlocks, buildDocxTocSection } from "./toc";

export interface ExportDocxOptions {
  locale?: Locale;
  chartPngFallbacks?: ReadonlyMap<string, Uint8Array>;
  svgToPng?: SvgPngRasterizer;
  coverBackgrounds?: PreRenderedCoverBackgrounds;
  compositeCoverBackground?: CoverBackgroundCompositor;
  rasterizeImageToPng?: (dataUrl: string) => Promise<string | null>;
}

interface PreparedDocxExport {
  markdown: string;
  assets: Record<string, string>;
  options: ExportDocxOptions;
}

const HAS_CHART_COMMENT_REGEX = /<!--\s*(?:colorbar|pie|donut)\b/i;
const HAS_INLINE_CONVERTIBLE_DATA_URL_REGEX =
  /data:image\/(?:svg\+xml|webp)(?:;[^,\s"'<>()]*)?,/i;
const HTML_IMG_SRC_REGEX =
  /<img\b[^<>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const ANGLE_BRACKET_DATA_URL_REGEX = /<(data:image\/[^>]*)>/i;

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

function buildLinkDefinitionStubs(
  linkDefinitions: DocxBodyConversionContext["linkDefinitions"]
): string {
  if (!linkDefinitions || linkDefinitions.size === 0) return "";
  const stubs: string[] = [];
  for (const id of linkDefinitions.keys()) {
    if (
      id.length === 0 ||
      /[\r\n]/.test(id) ||
      /(?<!\\)(?:\\\\)*[\[\]]/.test(id)
    ) {
      continue;
    }
    stubs.push(`[${id}]: #`);
  }
  return stubs.length > 0 ? `\n\n${stubs.join("\n\n")}\n` : "";
}

function buildSectionBlocks(
  markdownSlice: string,
  ctx: DocxBodyConversionContext
): FileChild[] {
  const stubs =
    markdownSlice.trim().length > 0
      ? `${buildFootnoteDefinitionStubs(ctx.footnoteDefinitions)}${buildLinkDefinitionStubs(ctx.linkDefinitions)}`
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
 * - Splits into separate Word sections per zone when `<!-- mainmatter -->` /
 *   `<!-- backmatter -->` directives are present.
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

  // Pre-collect all footnote and link definitions from the full document body so references
  // in an earlier zone can resolve definitions placed at the end of the document.
  const fullBodyMdast = parseMarkdownToMdast(parsed.body);
  const footnoteDefinitions = collectFootnoteDefinitions(fullBodyMdast);
  const linkDefinitions = collectLinkDefinitions(fullBodyMdast);

  const conversionCtx: DocxBodyConversionContext = {
    theme,
    assets,
    footnoteDefinitions,
    linkDefinitions,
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

function collectInlineConvertibleDataUrls(
  markdown: string,
  parsed: ReturnType<typeof parseMarkdownDocument>
): string[] {
  const urls = new Set<string>();
  const addCandidate = (raw: string | undefined, rawNodeSlice?: string) => {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (!isConvertibleDocxImageDataUrl(trimmed)) return;
    if (markdown.includes(trimmed)) {
      urls.add(trimmed);
      return;
    }
    if (rawNodeSlice) {
      const angleMatch = rawNodeSlice.match(ANGLE_BRACKET_DATA_URL_REGEX);
      const rawUrl = angleMatch?.[1]?.trim();
      if (rawUrl && isConvertibleDocxImageDataUrl(rawUrl) && markdown.includes(rawUrl)) {
        urls.add(rawUrl);
      }
    }
  };

  for (const value of [
    parsed.frontmatter.cover_image,
    parsed.frontmatter.back_cover_image,
    parsed.frontmatter.logo,
  ]) {
    addCandidate(value);
  }

  const mdast = parseMarkdownToMdast(parsed.body);
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const record = node as {
      type?: unknown;
      url?: unknown;
      value?: unknown;
      children?: unknown[];
      position?: { start?: { offset?: number }; end?: { offset?: number } };
    };

    if (record.type === "image" || record.type === "definition") {
      if (typeof record.url === "string") {
        const start = record.position?.start?.offset;
        const end = record.position?.end?.offset;
        const rawSlice =
          typeof start === "number" && typeof end === "number"
            ? parsed.body.slice(start, end)
            : undefined;
        addCandidate(record.url, rawSlice);
      }
    } else if (record.type === "html" && typeof record.value === "string") {
      HTML_IMG_SRC_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = HTML_IMG_SRC_REGEX.exec(record.value)) !== null) {
        addCandidate(match[1] ?? match[2] ?? match[3]);
      }
    }

    if (Array.isArray(record.children)) {
      for (const child of record.children) {
        visit(child);
      }
    }
  };

  visit(mdast);
  return Array.from(urls);
}

async function preRasterizeConvertibleImages(
  markdown: string,
  assets: Record<string, string>,
  rasterizeImageToPng?: ExportDocxOptions["rasterizeImageToPng"]
): Promise<{
  markdown: string;
  assets: Record<string, string>;
  parsed: ReturnType<typeof parseMarkdownDocument> | null;
}> {
  const convertibleAssetEntries = Object.entries(assets).filter(
    ([, value]) => typeof value === "string" && isConvertibleDocxImageDataUrl(value)
  );
  const hasInlineCandidate = HAS_INLINE_CONVERTIBLE_DATA_URL_REGEX.test(markdown);

  if (convertibleAssetEntries.length === 0 && !hasInlineCandidate) {
    return { markdown, assets, parsed: null };
  }

  const parsed = hasInlineCandidate ? parseMarkdownDocument(markdown) : null;
  const inlineUrls = parsed ? collectInlineConvertibleDataUrls(markdown, parsed) : [];

  if (convertibleAssetEntries.length === 0 && inlineUrls.length === 0) {
    return { markdown, assets, parsed };
  }

  const rasterizeCache = new Map<string, Promise<string | null>>();
  const rasterizeCached = (dataUrl: string): Promise<string | null> => {
    const key = dataUrl.trim();
    let pending = rasterizeCache.get(key);
    if (!pending) {
      pending = rasterizeAssetToPngDataUrl(key, rasterizeImageToPng);
      rasterizeCache.set(key, pending);
    }
    return pending;
  };

  const [convertedAssetResults, convertedInlineResults] = await Promise.all([
    Promise.all(
      convertibleAssetEntries.map(async ([key, value]) => ({
        key,
        converted: await rasterizeCached(value),
      }))
    ),
    Promise.all(
      inlineUrls.map(async (url) => ({
        url,
        converted: await rasterizeCached(url),
      }))
    ),
  ]);

  const nextAssets: Record<string, string> =
    convertibleAssetEntries.length > 0 ? { ...assets } : assets;
  for (const { key, converted } of convertedAssetResults) {
    if (converted !== null) {
      nextAssets[key] = converted;
    }
  }

  let nextMarkdown = markdown;
  const inlineReplacements = convertedInlineResults
    .filter((item): item is { url: string; converted: string } => item.converted !== null)
    .sort((a, b) => b.url.length - a.url.length);
  for (const { url, converted } of inlineReplacements) {
    nextMarkdown = nextMarkdown.split(url).join(converted);
  }

  return {
    markdown: nextMarkdown,
    assets: nextAssets,
    parsed: nextMarkdown === markdown ? parsed : null,
  };
}

async function prepareExportOptions(
  markdown: string,
  assets: Record<string, string>,
  options: ExportDocxOptions
): Promise<PreparedDocxExport> {
  const {
    markdown: preparedMarkdown,
    assets: preparedAssets,
    parsed: preParsed,
  } = await preRasterizeConvertibleImages(
    markdown,
    assets,
    options.rasterizeImageToPng
  );

  const needsCharts =
    !options.chartPngFallbacks && HAS_CHART_COMMENT_REGEX.test(preparedMarkdown);
  const needsCoverBg = !options.coverBackgrounds;
  if (!needsCharts && !needsCoverBg) {
    return { markdown: preparedMarkdown, assets: preparedAssets, options };
  }

  const locale = options.locale ?? "ja";
  const parsed = preParsed ?? parseMarkdownDocument(preparedMarkdown);
  const fm = parsed.frontmatter;
  const hasCoverImageToComposite =
    needsCoverBg &&
    fm.cover_overlay !== "none" &&
    fm.cover_overlay !== "none-dark" &&
    ((fm.cover && fm.cover_image.trim().length > 0) ||
      (fm.back_cover && fm.back_cover_image.trim().length > 0));

  if (!needsCharts && !hasCoverImageToComposite) {
    return { markdown: preparedMarkdown, assets: preparedAssets, options };
  }

  const theme = resolveDocxTheme(fm, locale);
  const [chartPngFallbacks, coverBackgrounds] = await Promise.all([
    needsCharts
      ? preRenderChartFallbacks(parseMarkdownToMdast(parsed.body), theme, options.svgToPng)
      : Promise.resolve(options.chartPngFallbacks),
    hasCoverImageToComposite
      ? preRenderCoverBackgrounds(
          fm,
          theme,
          preparedAssets,
          options.compositeCoverBackground
        )
      : Promise.resolve(options.coverBackgrounds),
  ]);

  return {
    markdown: preparedMarkdown,
    assets: preparedAssets,
    options: { ...options, chartPngFallbacks, coverBackgrounds },
  };
}

export async function exportMarkdownToDocxBlob(
  markdown: string,
  assets: Record<string, string> = {},
  options: ExportDocxOptions = {}
): Promise<Blob> {
  const prepared = await prepareExportOptions(markdown, assets, options);
  const doc = buildDocxDocument(
    prepared.markdown,
    prepared.assets,
    prepared.options
  );
  return Packer.toBlob(doc);
}

export async function exportMarkdownToDocxBuffer(
  markdown: string,
  assets: Record<string, string> = {},
  options: ExportDocxOptions = {}
): Promise<Buffer> {
  const prepared = await prepareExportOptions(markdown, assets, options);
  const doc = buildDocxDocument(
    prepared.markdown,
    prepared.assets,
    prepared.options
  );
  return Packer.toBuffer(doc);
}
