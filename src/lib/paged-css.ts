import { resolveDocumentLang } from "@/types/document";
import type {
  DocumentFrontmatter,
  DocumentLang,
  DocumentTheme,
  FontFamilyOption,
  HeadingNumberingMode,
  PageNumberStyle,
  PageOrientation,
  PageSize,
} from "@/types/document";
import type { Locale } from "./i18n";
import { sanitizeImageUrl } from "./markdown";
import type { DocumentZone, DocumentZoneKind } from "./document-zones";
import {
  compactZonePageNumberingOverrides,
  hasExplicitDocumentZones,
  resolvePageNumberingConfig,
  resolveZonePageNumberingConfig,
  type ZonePageNumberingOverrides,
} from "./page-numbering";

const PAGE_SIZE_METRICS: Record<PageSize, { width: string; height: string }> = {
  A4: { width: "210mm", height: "297mm" },
  A5: { width: "148mm", height: "210mm" },
  B5: { width: "182mm", height: "257mm" },
  Letter: { width: "8.5in", height: "11in" },
};

const FONT_STACK_SANS =
  '"Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", system-ui, sans-serif';
const FONT_STACK_SERIF =
  '"Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", Georgia, serif';
const FONT_STACK_SANS_EN =
  '"Inter", "Segoe UI", "Helvetica Neue", Arial, "Noto Sans", "Noto Sans JP", system-ui, sans-serif';
const FONT_STACK_SERIF_EN =
  'Georgia, "Times New Roman", "Noto Serif", "Noto Serif JP", serif';
const FONT_STACK_TECH_EN =
  '"IBM Plex Sans", "Inter", "Segoe UI", "Helvetica Neue", Arial, "IBM Plex Sans JP", "Noto Sans JP", system-ui, sans-serif';

function getPageDimensions(
  pageSize: PageSize,
  orientation: PageOrientation
): { cssSize: string; pageWidth: string; pageHeight: string } {
  const base = PAGE_SIZE_METRICS[pageSize] ?? PAGE_SIZE_METRICS.A4;
  const isLandscape = orientation === "landscape";
  const pageWidth = isLandscape ? base.height : base.width;
  const pageHeight = isLandscape ? base.width : base.height;
  return {
    cssSize: `${base.width} ${base.height} ${orientation}`,
    pageWidth,
    pageHeight,
  };
}

/**
 * 画面外ページ描画抑制（content-visibility: auto）を有効化するページ数しきい値。
 * 短文文書では全ページを即時描画状態に保ち（innerText 取得や短距離スクロールの整合性維持）、
 * 長文文書でのみ可視領域外ページの Style Recalculation / Layout コストを削減する。
 */
export const OFFSCREEN_PAGE_VISIBILITY_THRESHOLD = 16;

export function shouldEnablePageVisibilityCulling(pageCount: number): boolean {
  return (
    Number.isFinite(pageCount) &&
    pageCount >= OFFSCREEN_PAGE_VISIBILITY_THRESHOLD
  );
}

/**
 * 画面プレビュー時の画面外ページ描画抑制（content-visibility: auto）と
 * 印刷時の強制可視化（content-visibility: visible）を生成する。
 * Paged.js の PrintMedia ハンドラは @media screen を削除し @media print を展開するため、
 * buildPagedMediaCss とは分離して <style> 要素で直接適用する。
 */
export function buildPreviewPageVisibilityCss(
  pageSize: PageSize,
  orientation: PageOrientation
): string {
  const { pageWidth, pageHeight } = getPageDimensions(pageSize, orientation);
  return `@media screen {
  .paged-preview-canvas.is-page-visibility-auto .pagedjs_page {
    content-visibility: auto;
    contain-intrinsic-size: ${pageWidth} ${pageHeight};
  }
}

@media print {
  .paged-preview-canvas.is-page-visibility-auto .pagedjs_page,
  .paged-preview-canvas .pagedjs_page {
    content-visibility: visible !important;
    contain-intrinsic-size: none !important;
  }
}`;
}

function escapeCssString(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", " ")
    .replaceAll("\n", " ")
    .replace(/<\/style/gi, "<\\/style");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function normalizeSingleLineTitle(title: string): string {
  return title
    .replace(/([A-Za-z0-9])\s*(?:\\n|\r?\n|<br\s*\/?>)\s*([A-Za-z0-9])/gi, "$1 $2")
    .replace(/\s*(?:\\n|\r?\n|<br\s*\/?>)\s*/gi, "");
}

function formatMarginContent(
  template: string,
  fm: DocumentFrontmatter,
  suppressPageNumber = false
): string {
  if (!template || !template.trim()) {
    return "none";
  }

  let effectiveTemplate = template;
  if (
    suppressPageNumber &&
    (effectiveTemplate.includes("{page}") || effectiveTemplate.includes("{pages}"))
  ) {
    effectiveTemplate = effectiveTemplate
      .replace(/\s*\/\s*\{pages\}|\{pages\}\s*\/\s*/g, "")
      .replaceAll("{page}", "")
      .replaceAll("{pages}", "")
      .replace(/^\s*[-|/·•]+\s*|\s*[-|/·•]+\s*$/g, "")
      .trim();
    if (!effectiveTemplate) {
      return "none";
    }
  }

  const resolved = effectiveTemplate
    .replaceAll("{title}", normalizeSingleLineTitle(fm.title))
    .replaceAll("{author}", fm.author)
    .replaceAll("{recipient}", fm.recipient)
    .replaceAll("{date}", fm.date)
    .replaceAll("{page}", "__MD_PAGE__")
    .replaceAll("{pages}", "__MD_PAGES__");

  return `"${escapeCssString(resolved)}"`;
}

const WATERMARK_SVG_SIZE = 600;
const WATERMARK_TARGET_WIDTH = WATERMARK_SVG_SIZE * 0.8;
const WATERMARK_ANGLE_DEG = -45;
const WATERMARK_MIN_FONT_SIZE = 12;
const WATERMARK_MAX_FONT_SIZE = 160;
const WATERMARK_LETTER_SPACING_EM = 0.04;

function estimateWatermarkCharWidthEm(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code === 0x20 || code === 0x09) return 0.3;
  if ("ilI|!.,:;'`".includes(char)) return 0.32;
  if ("fjrt()-[]/\\".includes(char)) return 0.36;
  if ("MWmw@%".includes(char)) return 0.88;
  if (code >= 0x41 && code <= 0x5a) return 0.69;
  if (code >= 0x21 && code <= 0x7e) return 0.57;
  if (code >= 0xff61 && code <= 0xff9f) return 0.55;
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    code >= 0x1f000
  ) {
    return 1.0;
  }
  return 0.62;
}

function buildWatermarkSvgDataUri(label: string): string {
  const text = label.trim() || "CONFIDENTIAL";
  const chars = Array.from(text);
  const textWidthEm = chars.reduce(
    (sum, char) => sum + estimateWatermarkCharWidthEm(char),
    0
  );
  const gapCount = Math.max(0, chars.length - 1);
  const totalWidthEm = Math.max(
    0.5,
    textWidthEm + gapCount * WATERMARK_LETTER_SPACING_EM
  );
  const fontSize = Math.max(
    WATERMARK_MIN_FONT_SIZE,
    Math.min(
      WATERMARK_MAX_FONT_SIZE,
      Math.round(WATERMARK_TARGET_WIDTH / totalWidthEm)
    )
  );
  const letterSpacing =
    gapCount > 0
      ? Number((fontSize * WATERMARK_LETTER_SPACING_EM).toFixed(1))
      : 0;
  const center = WATERMARK_SVG_SIZE / 2;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WATERMARK_SVG_SIZE}" height="${WATERMARK_SVG_SIZE}" viewBox="0 0 ${WATERMARK_SVG_SIZE} ${WATERMARK_SVG_SIZE}"><g transform="translate(${center},${center}) rotate(${WATERMARK_ANGLE_DEG})"><text x="0" y="0" text-anchor="middle" dominant-baseline="central" font-family="sans-serif" font-size="${fontSize}" font-weight="700" letter-spacing="${letterSpacing}" fill="#64748b" fill-opacity="0.14">${escapeXml(text)}</text></g></svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function getThemeVariables(
  theme: DocumentTheme,
  primaryOverride: string,
  accentOverride: string,
  fontFamilyOverride: FontFamilyOption,
  docLang: DocumentLang
): string {
  const isEn = docLang === "en";
  const fontSans = isEn ? FONT_STACK_SANS_EN : FONT_STACK_SANS;
  const fontSerif = isEn ? FONT_STACK_SERIF_EN : FONT_STACK_SERIF;
  const fontTechSans = isEn
    ? FONT_STACK_TECH_EN
    : '"IBM Plex Sans JP", "Noto Sans JP", "Hiragino Sans", "Yu Gothic", system-ui, sans-serif';
  const fontTechHeading = isEn
    ? FONT_STACK_TECH_EN
    : '"IBM Plex Sans JP", "Noto Sans JP", "Hiragino Sans", "Yu Gothic", system-ui, sans-serif';
  const fontMinimalHeading = isEn
    ? FONT_STACK_SANS_EN
    : '"Noto Sans JP", "Hiragino Sans", system-ui, sans-serif';

  let baseVars = "";

  switch (theme) {
    case "technical":
      baseVars = `
        --doc-primary: #0f172a;
        --doc-accent: #0284c7;
        --doc-accent-soft: #e0f2fe;
        --doc-text: #1e293b;
        --doc-muted: #64748b;
        --doc-border: #cbd5e1;
        --doc-bg-subtle: #f8fafc;
        --doc-cover-bg: #0f172a;
        --doc-cover-text: #f8fafc;
        --doc-cover-accent: #38bdf8;
        --doc-font-sans: ${fontTechSans};
        --doc-font-heading: ${fontTechHeading};
        --doc-font-mono: "JetBrains Mono", "Fira Code", "Consolas", monospace;
      `;
      break;
    case "minimal":
      baseVars = `
        --doc-primary: #18181b;
        --doc-accent: #52525b;
        --doc-accent-soft: #f4f4f5;
        --doc-text: #27272a;
        --doc-muted: #71717a;
        --doc-border: #e4e4e7;
        --doc-bg-subtle: #fafafa;
        --doc-cover-bg: #ffffff;
        --doc-cover-text: #18181b;
        --doc-cover-accent: #18181b;
        --doc-font-sans: ${fontSerif};
        --doc-font-heading: ${fontMinimalHeading};
        --doc-font-mono: "JetBrains Mono", "Consolas", monospace;
      `;
      break;
    case "business":
    default:
      baseVars = `
        --doc-primary: #1e3a5f;
        --doc-accent: #2563eb;
        --doc-accent-soft: #eff6ff;
        --doc-text: #1f2937;
        --doc-muted: #6b7280;
        --doc-border: #d1d5db;
        --doc-bg-subtle: #f9fafb;
        --doc-cover-bg: #1e3a5f;
        --doc-cover-text: #ffffff;
        --doc-cover-accent: #60a5fa;
        --doc-font-sans: ${fontSans};
        --doc-font-heading: ${fontSans};
        --doc-font-mono: "JetBrains Mono", "Consolas", monospace;
      `;
      break;
  }

  const overrides: string[] = [];

  if (primaryOverride) {
    overrides.push(`--doc-primary: ${primaryOverride};`);
    if (theme === "business" || theme === "technical") {
      overrides.push(`--doc-cover-bg: ${primaryOverride};`);
    } else if (theme === "minimal") {
      overrides.push(`--doc-cover-text: ${primaryOverride};`);
    }
  }

  if (accentOverride) {
    overrides.push(`--doc-accent: ${accentOverride};`);
    overrides.push(`--doc-cover-accent: ${accentOverride};`);
  }

  if (fontFamilyOverride === "sans") {
    overrides.push(`--doc-font-sans: ${fontSans};`);
    overrides.push(`--doc-font-heading: ${fontSans};`);
  } else if (fontFamilyOverride === "serif") {
    overrides.push(`--doc-font-sans: ${fontSerif};`);
    overrides.push(`--doc-font-heading: ${fontSerif};`);
  }

  return `${baseVars}\n${overrides.join("\n")}`;
}

function buildHeadingNumberingCss(
  mode: HeadingNumberingMode | undefined,
  docLang: DocumentLang
): string {
  if (mode !== "decimal" && mode !== "chapter" && mode !== "chapter-section") {
    return "";
  }

  const scope = `.doc-root.heading-num-${mode}`;
  const isEn = docLang === "en";

  const formatBody = {
    h1:
      mode === "decimal"
        ? 'counter(doc-h1) "."'
        : isEn
          ? '"Chapter " counter(doc-h1)'
          : '"第" counter(doc-h1) "章"',
    h2:
      mode === "chapter-section"
        ? isEn
          ? '"Section " counter(doc-h1) "." counter(doc-h2)'
          : '"第" counter(doc-h2) "節"'
        : 'counter(doc-h1) "." counter(doc-h2)',
    h3:
      mode === "chapter-section" && !isEn
        ? '"第" counter(doc-h3) "項"'
        : 'counter(doc-h1) "." counter(doc-h2) "." counter(doc-h3)',
    h4:
      mode === "chapter-section" && !isEn
        ? '"(" counter(doc-h4) ")"'
        : 'counter(doc-h1) "." counter(doc-h2) "." counter(doc-h3) "." counter(doc-h4)',
  };

  const formatToc = {
    h1: formatBody.h1.replaceAll("doc-h", "toc-h"),
    h2: formatBody.h2.replaceAll("doc-h", "toc-h"),
    h3: formatBody.h3.replaceAll("doc-h", "toc-h"),
  };

  return `
    /* 見出し自動番号付け（CSS カウンタ） */
    /* Paged.js の Counters マージ処理で +1 の省略シリアライズを避けるため深い階層から順に宣言する */
    ${scope} .doc-body {
      counter-reset: doc-h4 0 doc-h3 0 doc-h2 0 doc-h1 0;
    }

    ${scope} .doc-body h1 {
      counter-reset: doc-h4 0 doc-h3 0 doc-h2 0;
      counter-increment: doc-h1 1;
    }

    ${scope} .doc-body h2 {
      counter-reset: doc-h4 0 doc-h3 0;
      counter-increment: doc-h2 1;
    }

    ${scope} .doc-body h3 {
      counter-reset: doc-h4 0;
      counter-increment: doc-h3 1;
    }

    ${scope} .doc-body h4 {
      counter-increment: doc-h4 1;
    }

    ${scope} .doc-body h1::before,
    ${scope} .doc-body h2::before,
    ${scope} .doc-body h3::before,
    ${scope} .doc-body h4::before {
      margin-right: 0.45em;
      font-variant-numeric: tabular-nums;
    }

    ${scope} .doc-body h1::before {
      content: ${formatBody.h1};
    }

    ${scope} .doc-body h2::before {
      content: ${formatBody.h2};
    }

    ${scope} .doc-body h3::before {
      content: ${formatBody.h3};
    }

    ${scope} .doc-body h4::before {
      content: ${formatBody.h4};
    }

    ${scope} .doc-toc .toc-list {
      counter-reset: toc-h3 0 toc-h2 0 toc-h1 0;
    }

    ${scope} .doc-toc .toc-level-1 {
      counter-reset: toc-h3 0 toc-h2 0;
      counter-increment: toc-h1 1;
    }

    ${scope} .doc-toc .toc-level-2 {
      counter-reset: toc-h3 0;
      counter-increment: toc-h2 1;
    }

    ${scope} .doc-toc .toc-level-3 {
      counter-increment: toc-h3 1;
    }

    ${scope} .doc-toc .toc-level-1 .toc-text::before,
    ${scope} .doc-toc .toc-level-2 .toc-text::before,
    ${scope} .doc-toc .toc-level-3 .toc-text::before {
      margin-right: 0.45em;
      font-variant-numeric: tabular-nums;
    }

    ${scope} .doc-toc .toc-level-1 .toc-text::before {
      content: ${formatToc.h1};
    }

    ${scope} .doc-toc .toc-level-2 .toc-text::before {
      content: ${formatToc.h2};
    }

    ${scope} .doc-toc .toc-level-3 .toc-text::before {
      content: ${formatToc.h3};
    }
  `;
}

function buildFrontmatterPageCss(style: PageNumberStyle, strictWatermarkRule: string): string {
  const show = style !== "none";
  const bottomRight = show
    ? `@bottom-right { content: "__MD_PAGE__"; font-family: var(--doc-font-sans); font-size: 8.5pt; font-variant-numeric: tabular-nums; color: var(--doc-muted); border: none; padding-top: 2.5mm; margin-top: 4mm; vertical-align: top; }`
    : `@bottom-right { content: none; border: none; background-image: none; }`;
  const body = `${strictWatermarkRule}
      @top-left { content: none; border: none; background-image: none; }
      @top-center { content: none; border: none; background-image: none; }
      @top-right { content: none; border: none; background-image: none; }
      @bottom-left { content: none; border: none; background-image: none; }
      @bottom-center { content: none; border: none; background-image: none; }
      ${bottomRight}`;
  const suppress = show
    ? `.pagedjs_frontmatter_page .pagedjs_margin-top > .pagedjs_margin, .pagedjs_frontmatter_page .pagedjs_margin-bottom-left, .pagedjs_frontmatter_page .pagedjs_margin-bottom-center, .pagedjs_toc_page .pagedjs_margin-top > .pagedjs_margin, .pagedjs_toc_page .pagedjs_margin-bottom-left, .pagedjs_toc_page .pagedjs_margin-bottom-center { visibility: hidden !important; border: none !important; background-image: none !important; }
    .pagedjs_frontmatter_page .pagedjs_margin-bottom, .pagedjs_toc_page .pagedjs_margin-bottom { grid-template-columns: 0 0 1fr !important; }`
    : `.pagedjs_frontmatter_page .pagedjs_margin-top > .pagedjs_margin, .pagedjs_frontmatter_page .pagedjs_margin-bottom > .pagedjs_margin,
    .pagedjs_toc_page .pagedjs_margin-top > .pagedjs_margin,
    .pagedjs_toc_page .pagedjs_margin-bottom > .pagedjs_margin { visibility: hidden !important; border: none !important; background-image: none !important; }`;

  return `\n    @page toc {\n      ${body}\n    }\n    @page frontmatter {\n      ${body}\n    }\n    ${suppress}`;
}

export interface PagedMediaImageAssets {
  logoUrl?: string;
  coverImageUrl?: string;
  backCoverImageUrl?: string;
}

const VALID_ZONE_KINDS: ReadonlySet<DocumentZoneKind> = new Set([
  "front",
  "main",
  "back",
]);

export interface SuppressedZoneMargins {
  topLeft?: string;
  topRight?: string;
  bottomLeft?: string;
  bottomRight?: string;
}

export interface BuildZonePagedCssOptions {
  includeToc?: boolean;
  suppressedMargins?: SuppressedZoneMargins;
}

const ZONE_MARGIN_ENTRIES: ReadonlyArray<
  readonly [keyof SuppressedZoneMargins, string]
> = [
  ["topLeft", "@top-left"],
  ["topRight", "@top-right"],
  ["bottomLeft", "@bottom-left"],
  ["bottomRight", "@bottom-right"],
];

export function buildZonePagedCss(
  zones: readonly DocumentZone[] | undefined,
  config?: ZonePageNumberingOverrides,
  options?: BuildZonePagedCssOptions
): string {
  if (!hasExplicitDocumentZones(zones)) return "";
  const resolved = resolveZonePageNumberingConfig(config);
  const includeToc = Boolean(options?.includeToc);
  const suppressedMargins = options?.suppressedMargins;
  const seen = new Set<DocumentZoneKind>();
  const activeZones: DocumentZoneKind[] = [];
  for (const item of zones ?? []) {
    if (
      !VALID_ZONE_KINDS.has(item.zone) ||
      seen.has(item.zone) ||
      item.content.trim().length === 0
    ) {
      continue;
    }
    seen.add(item.zone);
    activeZones.push(item.zone);
  }
  const hasFrontContent = seen.has("front");
  if (includeToc && !hasFrontContent) {
    activeZones.unshift("front");
  }
  if (activeZones.length === 0) return "";

  return activeZones
    .map((zone) => {
      const rule = resolved[zone];
      const pageName = `zone-${zone}`;
      const marginRules: string[] = [];
      if (rule.style === "none") {
        if (suppressedMargins === undefined) {
          marginRules.push(
            `      @bottom-right {\n        content: none;\n      }`
          );
        } else {
          for (const [key, atRule] of ZONE_MARGIN_ENTRIES) {
            const content = suppressedMargins[key];
            if (content !== undefined) {
              marginRules.push(
                `      ${atRule} {\n        content: ${content};\n      }`
              );
            }
          }
        }
      } else if (zone === "front") {
        marginRules.push(
          `      @bottom-right {\n        content: "__MD_PAGE__";\n      }`
        );
      }
      const pageRule =
        marginRules.length > 0
          ? `    @page ${pageName} {\n${marginRules.join("\n")}\n    }`
          : `    @page ${pageName} {\n    }`;

      if (zone === "front" && includeToc) {
        const tocRule = `    .doc-toc {
      page: ${pageName};
    }`;
        const frontZoneRule = hasFrontContent
          ? `\n\n    .doc-zone-front {
      page: ${pageName};
    }`
          : "";
        return `${pageRule}\n\n${tocRule}${frontZoneRule}`;
      }

      return `${pageRule}

    .doc-zone-${zone} {
      page: ${pageName};
    }`;
    })
    .join("\n\n");
}

export interface BuildPagedMediaCssOptions {
  locale?: Locale;
  zones?: readonly DocumentZone[];
  zoneNumbering?: ZonePageNumberingOverrides;
}

export function buildPagedMediaCss(
  fm: DocumentFrontmatter,
  imageAssets: PagedMediaImageAssets = {},
  options: BuildPagedMediaCssOptions = {}
): string {
  const docLang = resolveDocumentLang(fm.lang, options.locale ?? "ja");
  const coverLineBreak = docLang === "en" ? "auto" : "strict";
  const coverWordBreak = docLang === "en" ? "normal" : "auto-phrase";
  const { cssSize, pageHeight } = getPageDimensions(
    fm.page_size,
    fm.orientation
  );
  const fullPageHeight = `calc(var(--pagedjs-pagebox-height, ${pageHeight}) - var(--pagedjs-margin-top, 0px) - var(--pagedjs-margin-bottom, 0px) - 0.5mm)`;
  const maxImageHeight = `calc(${pageHeight} - 52mm)`;
  const maxPlaceholderHeight = `calc(${pageHeight} - 68mm)`;

  const isConfidential =
    fm.confidential_mode === "standard" || fm.confidential_mode === "strict";
  const label = fm.confidential_label.trim() || "CONFIDENTIAL";

  const rawHeaderRight = fm.header_right.trim();
  const effectiveHeaderRight = isConfidential
    ? rawHeaderRight
      ? `${label} | ${rawHeaderRight}`
      : label
    : fm.header_right;

  const rawFooterLeft = fm.footer_left.trim();
  const effectiveFooterLeft = isConfidential
    ? rawFooterLeft
      ? `${rawFooterLeft} | ${label}`
      : label
    : fm.footer_left;

  const effectiveZoneConfig =
    options.zoneNumbering !== undefined
      ? resolveZonePageNumberingConfig(options.zoneNumbering)
      : resolvePageNumberingConfig(fm);
  const effectiveZoneOverrides =
    options.zoneNumbering ?? compactZonePageNumberingOverrides(effectiveZoneConfig);
  const hasExplicitZones = hasExplicitDocumentZones(options.zones);
  const suppressMainPageNumbers =
    !hasExplicitZones && effectiveZoneConfig.main.style === "none";

  const headerLeft = formatMarginContent(fm.header_left, fm, suppressMainPageNumbers);
  const headerRight = formatMarginContent(effectiveHeaderRight, fm, suppressMainPageNumbers);
  const footerLeft = formatMarginContent(effectiveFooterLeft, fm, suppressMainPageNumbers);
  const footerRight = formatMarginContent(fm.footer_right, fm, suppressMainPageNumbers);

  const logoSrc = sanitizeImageUrl(
    imageAssets.logoUrl || (fm.logo.startsWith("asset:") ? "" : fm.logo)
  );
  const hasCoverBg = Boolean(
    sanitizeImageUrl(
      imageAssets.coverImageUrl ||
        (fm.cover_image && !fm.cover_image.startsWith("asset:")
          ? fm.cover_image
          : "")
    )
  );
  const hasBackCoverBg = Boolean(
    sanitizeImageUrl(
      imageAssets.backCoverImageUrl ||
        (fm.back_cover_image && !fm.back_cover_image.startsWith("asset:")
          ? fm.back_cover_image
          : "")
    )
  );

  const showHeaderLogo =
    Boolean(logoSrc) &&
    (fm.logo_position === "header-only" ||
      fm.logo_position === "cover-and-header");

  const sharedTopBoxStyle = `
    height: 11mm;
    border-bottom: 0.5pt solid var(--doc-border);
    padding-bottom: 2.5mm;
    margin-bottom: 4mm;
    vertical-align: bottom;
  `;

  const topCenterRule = showHeaderLogo
    ? `
      @top-center {
        content: "";
        background-image: url("${escapeCssString(logoSrc)}");
        background-repeat: no-repeat;
        background-position: center bottom;
        background-origin: content-box;
        background-size: contain;
        width: 28mm;
        ${sharedTopBoxStyle}
      }
    `
    : `@top-center { content: none; }`;

  const strictWatermarkRule =
    fm.confidential_mode === "strict"
      ? `
        background-image: url("${buildWatermarkSvgDataUri(label)}");
        background-repeat: no-repeat;
        background-position: center;
        background-size: contain;
      `
      : "";

  const tocInFrontZone = fm.toc && hasExplicitZones;
  const suppressedMargins: SuppressedZoneMargins = {};
  const suppressedHeaderLeft = formatMarginContent(fm.header_left, fm, true);
  if (suppressedHeaderLeft !== headerLeft) {
    suppressedMargins.topLeft = suppressedHeaderLeft;
  }
  const suppressedHeaderRight = formatMarginContent(effectiveHeaderRight, fm, true);
  if (suppressedHeaderRight !== headerRight) {
    suppressedMargins.topRight = suppressedHeaderRight;
  }
  const suppressedFooterLeft = formatMarginContent(effectiveFooterLeft, fm, true);
  if (suppressedFooterLeft !== footerLeft) {
    suppressedMargins.bottomLeft = suppressedFooterLeft;
  }
  const suppressedFooterRight = formatMarginContent(fm.footer_right, fm, true);
  if (suppressedFooterRight !== footerRight) {
    suppressedMargins.bottomRight = suppressedFooterRight;
  }
  const zonePagedCss = buildZonePagedCss(
    options.zones,
    effectiveZoneOverrides,
    { includeToc: fm.toc, suppressedMargins }
  );

  const backCoverImageCss = `
      .doc-backcover.has-backcover-image {
        position: relative;
        background-color: transparent !important;
      }
      .doc-backcover .backcover-bg-img {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        z-index: 0;
      }
      .doc-backcover .backcover-bg-overlay {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        z-index: 1;
        pointer-events: none;
      }
      .doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-bg-overlay {
        background-color: rgba(255, 255, 255, 0.82);
      }
      .doc-backcover.has-backcover-image.backcover-overlay-dark-fade .backcover-bg-overlay {
        background-color: rgba(15, 23, 42, 0.82);
      }
      .doc-backcover.has-backcover-image.backcover-overlay-none .backcover-bg-overlay,
      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-bg-overlay {
        display: none;
      }
      .doc-backcover.has-backcover-image .backcover-inner {
        position: absolute;
        z-index: 2;
      }
      .doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-inner,
      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-inner {
        border-top: 1pt solid var(--doc-border);
      }
      .doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-title,
      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-title {
        color: var(--doc-primary);
      }
      .doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-divider,
      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-divider {
        background-color: var(--doc-accent);
      }
      .doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-text,
      .doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-meta,
      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-text,
      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-meta {
        color: var(--doc-muted);
      }
      .doc-backcover.has-backcover-image.backcover-overlay-dark-fade .backcover-inner,
      .doc-backcover.has-backcover-image.backcover-overlay-none .backcover-inner {
        border-top: 1pt solid rgba(255, 255, 255, 0.26);
      }
      .doc-backcover.has-backcover-image.backcover-overlay-dark-fade .backcover-title,
      .doc-backcover.has-backcover-image.backcover-overlay-none .backcover-title {
        color: #ffffff;
        text-shadow: 0 1px 4px rgba(0, 0, 0, 0.28);
      }
      .doc-backcover.has-backcover-image.backcover-overlay-dark-fade .backcover-divider,
      .doc-backcover.has-backcover-image.backcover-overlay-none .backcover-divider {
        background-color: rgba(255, 255, 255, 0.55);
      }
      .doc-backcover.has-backcover-image.backcover-overlay-dark-fade .backcover-text,
      .doc-backcover.has-backcover-image.backcover-overlay-dark-fade .backcover-meta,
      .doc-backcover.has-backcover-image.backcover-overlay-none .backcover-text,
      .doc-backcover.has-backcover-image.backcover-overlay-none .backcover-meta {
        color: #f8fafc;
        opacity: 0.95;
        text-shadow: 0 1px 3px rgba(0, 0, 0, 0.30);
      }
    `;

  const isFootnotePlacement = (fm.footnote_placement ?? "footnote") === "footnote";
  const atFootnoteRule = isFootnotePlacement
    ? `\n\n      @footnote {\n        border-top: 0.5pt solid var(--doc-border);\n        padding-top: 2.5mm;\n        margin-top: 4mm;\n      }`
    : "";
  const pageFootnoteCss = isFootnotePlacement
    ? `

    .doc-footnote {
      float: footnote;
      font-size: 8.5pt;
      line-height: 1.5;
      color: var(--doc-muted);
    }

    ::footnote-call {
      content: counter(footnote);
      font-variant-position: normal;
      vertical-align: super;
      font-size: 0.72em;
      line-height: 0;
      color: var(--doc-accent);
      font-weight: 600;
      padding-left: 0.1em;
    }

    ::footnote-marker {
      content: counter(footnote-marker) ". ";
      vertical-align: super;
      font-size: 0.85em;
      font-weight: 600;
      color: var(--doc-accent);
    }`
    : "";

  return `
    :root {
      ${getThemeVariables(
        fm.theme,
        fm.primary_color,
        fm.accent_color,
        fm.font_family,
        docLang
      )}
    }

    @page {
      size: ${cssSize};
      margin: 22mm 18mm 22mm 18mm;
      ${strictWatermarkRule}

      @top-left {
        content: ${headerLeft};
        font-family: var(--doc-font-sans);
        font-size: 8.5pt;
        color: var(--doc-muted);
        ${sharedTopBoxStyle}
      }

      ${topCenterRule}

      @top-right {
        content: ${headerRight};
        font-family: var(--doc-font-sans);
        font-size: 8.5pt;
        color: var(--doc-muted);
        ${sharedTopBoxStyle}
      }

      @bottom-left {
        content: ${footerLeft};
        font-family: var(--doc-font-sans);
        font-size: 8.5pt;
        color: var(--doc-muted);
        border-top: 0.5pt solid var(--doc-border);
        padding-top: 2.5mm;
        margin-top: 4mm;
        vertical-align: top;
      }

      @bottom-center {
        content: none;
      }

      @bottom-right {
        content: ${footerRight};
        font-family: var(--doc-font-sans);
        font-size: 8.5pt;
        font-variant-numeric: tabular-nums;
        color: var(--doc-muted);
        border-top: 0.5pt solid var(--doc-border);
        padding-top: 2.5mm;
        margin-top: 4mm;
        vertical-align: top;
      }${atFootnoteRule}
    }

    @page cover {
      margin: 0;
      background-color: ${hasCoverBg ? "transparent" : "var(--doc-cover-bg)"};
      background-image: none !important;
      @top-left { content: none; }
      @top-center { content: none; }
      @top-right { content: none; }
      @bottom-left { content: none; }
      @bottom-center { content: none; }
      @bottom-right { content: none; }
    }

    ${buildFrontmatterPageCss(effectiveZoneConfig.front.style, strictWatermarkRule)}

    @page chapter {
      margin: 0;
      background-color: var(--doc-bg-subtle);
      ${strictWatermarkRule || "background-image: none !important;"}
      @top-left { content: none; }
      @top-center { content: none; }
      @top-right { content: none; }
      @bottom-left { content: none; }
      @bottom-center { content: none; }
      @bottom-right { content: none; }
    }

    @page backcover {
      margin: 0;
      background-color: ${hasBackCoverBg ? "transparent" : "var(--doc-bg-subtle)"};
      background-image: none !important;
      @top-left { content: none; }
      @top-center { content: none; }
      @top-right { content: none; }
      @bottom-left { content: none; }
      @bottom-center { content: none; }
      @bottom-right { content: none; }
    }${zonePagedCss ? `\n\n${zonePagedCss}` : ""}

    /* Blink 系ブラウザで --pagedjs-margin-* の変更が .pagedjs_pagebox の CSS Grid トラックへ即反映されない不具合を回避 */
    .pagedjs_cover_page .pagedjs_pagebox,
    .pagedjs_chapter_page .pagedjs_pagebox,
    .pagedjs_backcover_page .pagedjs_pagebox {
      grid-template-columns: [left] 0px [center] var(--pagedjs-pagebox-width) [right] 0px !important;
      grid-template-rows: [header] 0px [page] var(--pagedjs-pagebox-height) [footer] 0px !important;
    }

    .doc-root {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      font-family: var(--doc-font-sans);
      font-size: ${fm.font_size}pt;
      line-height: ${fm.line_height};
      color: var(--doc-text);
    }

    .doc-root * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }

    ${buildCoverCss({ fullPageHeight, coverLineBreak, coverWordBreak })}

    .doc-chapter-cover {
      page: chapter;
      break-before: page;
      break-after: page;
      break-inside: avoid;
      page-break-inside: avoid;
      width: 100%;
      height: ${fullPageHeight};
      max-height: 100%;
      overflow: hidden;
      background-color: transparent;
      border-left: 7mm solid var(--doc-primary);
      display: flex;
      flex-direction: column;
      justify-content: center;
      padding: 28mm 24mm;
    }

    .chapter-cover-inner {
      display: flex;
      flex-direction: column;
      gap: 6mm;
    }

    .chapter-cover-bar {
      width: 18mm;
      height: 1.5mm;
      background-color: var(--doc-accent);
    }

    .doc-chapter-cover h1 {
      font-family: var(--doc-font-heading);
      font-size: 24pt;
      font-weight: 700;
      line-height: 1.35;
      color: var(--doc-primary);
      margin: 0;
      padding: 0;
      border: none;
    }

    .doc-chapter-cover .chapter-cover-lead {
      font-size: 11.5pt;
      line-height: 1.75;
      color: var(--doc-muted);
      margin-top: 2mm;
    }

    .doc-chapter-cover .chapter-cover-lead p {
      margin: 0 0 3mm 0;
      text-align: left;
    }

    .doc-chapter-cover .chapter-cover-lead p:last-child {
      margin-bottom: 0;
    }

    ${buildTocCss(tocInFrontZone)}

    .doc-backcover {
      page: backcover;
      break-before: page;
      break-inside: avoid;
      page-break-inside: avoid;
      position: relative;
      display: block;
      width: 100%;
      height: ${fullPageHeight};
      max-height: 100%;
      overflow: hidden;
      background-color: var(--doc-bg-subtle);
      color: var(--doc-text);
    }

    ${backCoverImageCss}

    .backcover-inner {
      position: absolute;
      left: 24mm;
      right: 24mm;
      bottom: 26mm;
      max-height: calc(100% - 52mm);
      overflow: hidden;
      z-index: 2;
      border-top: 1pt solid var(--doc-border);
      padding-top: 6mm;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .backcover-title {
      font-family: var(--doc-font-heading);
      font-size: 12pt;
      font-weight: 700;
      color: var(--doc-primary);
      margin-bottom: 3mm;
    }

    .backcover-divider {
      width: 14mm;
      height: 1pt;
      background-color: var(--doc-accent);
      margin-bottom: 4mm;
    }

    .backcover-text {
      font-size: 9pt;
      line-height: 1.7;
      color: var(--doc-muted);
      margin: 0 0 5mm 0;
    }

    .backcover-meta {
      display: flex;
      justify-content: space-between;
      font-size: 8.5pt;
      color: var(--doc-muted);
    }

    ${buildBadgeCss()}

    ${buildColorBarCss()}

    ${buildCardCss()}

    ${buildChartCss()}

    .doc-body h1,
    .doc-body h2,
    .doc-body h3,
    .doc-body h4 {
      font-family: var(--doc-font-heading);
      color: var(--doc-primary);
      break-after: avoid;
      page-break-after: avoid;
      line-height: 1.35;
    }

    .doc-body h1 {
      font-size: 17pt;
      font-weight: 700;
      margin: 10mm 0 4.5mm 0;
      padding-bottom: 2mm;
      border-bottom: 1.5pt solid var(--doc-primary);
    }

    .theme-technical .doc-body h1 {
      border-bottom: none;
      border-left: 3.5pt solid var(--doc-accent);
      padding-left: 3.5mm;
      padding-bottom: 0;
    }

    .theme-minimal .doc-body h1 {
      border-bottom: 0.75pt solid var(--doc-border);
    }

    .doc-body h2 {
      font-size: 13pt;
      font-weight: 700;
      margin: 7mm 0 3mm 0;
      color: var(--doc-primary);
    }

    .theme-business .doc-body h2 {
      border-left: 2.5pt solid var(--doc-accent);
      padding-left: 3mm;
    }

    .doc-body h3 {
      font-size: 11pt;
      font-weight: 700;
      margin: 5mm 0 2mm 0;
    }

    .doc-body h1:first-child,
    .doc-body h2:first-child,
    .doc-body h3:first-child,
    .doc-body h4:first-child,
    .doc-body h5:first-child,
    .doc-body h6:first-child {
      margin-top: 0;
    }

    /* Paged.js の Following モジュールは + セレクタを *[data-following*=...] (詳細度 0,1,0) へ
       変換するため、.doc-body h1..h6 (詳細度 0,1,1) を確実に上書きする !important を付与する */
    .doc-body .page-break + h1,
    .doc-body .page-break + h2,
    .doc-body .page-break + h3,
    .doc-body .page-break + h4,
    .doc-body .page-break + h5,
    .doc-body .page-break + h6 {
      margin-top: 0 !important;
    }


    /* 見出し行ハイライト（階層連動 + バッジ連動 + <!-- hl: ... --> 上書き） */
    .doc-body h1 .doc-badge,
    .doc-body h2 .doc-badge,
    .doc-body h3 .doc-badge {
      box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.72);
    }

    .doc-root.heading-hl-tinted .doc-body h1:not(.doc-chapter-cover h1):not(.doc-hl-none):not(.doc-hl-custom) {
      background-color: color-mix(in srgb, var(--doc-primary) 10%, #ffffff);
      color: var(--doc-primary);
      border-bottom: none;
      border-left: 4pt solid var(--doc-primary);
      padding: 2.5mm 4mm;
      border-radius: 1mm;
    }

    .doc-root.heading-hl-tinted .doc-body h2:not(.doc-hl-none):not(.doc-hl-custom) {
      background-color: color-mix(in srgb, var(--doc-accent) 9%, #ffffff);
      color: var(--doc-primary);
      border-left: 3pt solid var(--doc-accent);
      padding: 1.8mm 3.5mm;
      border-radius: 1mm;
    }

    .doc-root.heading-hl-tinted .doc-body h3:not(.doc-hl-none):not(.doc-hl-custom) {
      background-color: color-mix(in srgb, var(--doc-accent) 4%, #ffffff);
      color: var(--doc-primary);
      border-left: 2pt solid color-mix(in srgb, var(--doc-accent) 65%, #ffffff);
      padding: 1.2mm 3mm;
      border-radius: 1mm;
    }

    .doc-root.heading-hl-solid .doc-body h1:not(.doc-chapter-cover h1):not(.doc-hl-none):not(.doc-hl-custom) {
      background-color: var(--doc-primary);
      color: #ffffff;
      border: none;
      padding: 2.8mm 4.5mm;
      border-radius: 1mm;
    }

    .doc-root.heading-hl-solid .doc-body h1:not(.doc-chapter-cover h1):not(.doc-hl-none):not(.doc-hl-custom) code {
      background-color: rgba(255, 255, 255, 0.2);
      color: #ffffff;
    }

    .doc-root.heading-hl-solid .doc-body h2:not(.doc-hl-none):not(.doc-hl-custom) {
      background-color: color-mix(in srgb, var(--doc-primary) 10%, #ffffff);
      color: var(--doc-primary);
      border-left: 3.5pt solid var(--doc-primary);
      padding: 1.8mm 3.5mm;
      border-radius: 1mm;
    }

    .doc-root.heading-hl-solid .doc-body h3:not(.doc-hl-none):not(.doc-hl-custom) {
      background-color: transparent;
      color: var(--doc-primary);
      border-left: 2.5pt solid var(--doc-accent);
      padding: 0.8mm 0 0.8mm 3mm;
    }

    .doc-root:not(.heading-hl-none) .doc-body .doc-hl-custom {
      border-bottom: none;
      padding: 2mm 3.8mm;
      border-radius: 1mm;
    }

    .doc-root:not(.heading-hl-none) .doc-body h1.doc-hl-custom {
      padding: 2.5mm 4.2mm;
    }

    .doc-root:not(.heading-hl-none) .doc-body h3.doc-hl-custom {
      padding: 1.4mm 3mm;
    }

    .doc-root:not(.heading-hl-none) .doc-body .doc-hl-critical {
      background-color: #fff1f2;
      color: #9f1239;
      border-left: 3.5pt solid #be123c;
    }

    .doc-root.heading-hl-solid .doc-body h1.doc-hl-critical {
      background-color: #9f1239;
      color: #ffffff;
      border-left: none;
    }

    .doc-root:not(.heading-hl-none) .doc-body .doc-hl-high {
      background-color: #fff7ed;
      color: #c2410c;
      border-left: 3.5pt solid #ea580c;
    }

    .doc-root.heading-hl-solid .doc-body h1.doc-hl-high {
      background-color: #c2410c;
      color: #ffffff;
      border-left: none;
    }

    .doc-root:not(.heading-hl-none) .doc-body .doc-hl-medium {
      background-color: #fffbeb;
      color: #b45309;
      border-left: 3.5pt solid #d97706;
    }

    .doc-root.heading-hl-solid .doc-body h1.doc-hl-medium {
      background-color: #b45309;
      color: #ffffff;
      border-left: none;
    }

    .doc-root:not(.heading-hl-none) .doc-body .doc-hl-low {
      background-color: #f0fdf4;
      color: #15803d;
      border-left: 3.5pt solid #16a34a;
    }

    .doc-root.heading-hl-solid .doc-body h1.doc-hl-low {
      background-color: #15803d;
      color: #ffffff;
      border-left: none;
    }

    .doc-root:not(.heading-hl-none) .doc-body .doc-hl-info {
      background-color: #eff6ff;
      color: #1d4ed8;
      border-left: 3.5pt solid #2563eb;
    }

    .doc-root.heading-hl-solid .doc-body h1.doc-hl-info {
      background-color: #1d4ed8;
      color: #ffffff;
      border-left: none;
    }

    .doc-root:not(.heading-hl-none) .doc-body .doc-hl-scoping {
      background-color: #f5f3ff;
      color: #6d28d9;
      border-left: 3.5pt solid #7c3aed;
    }

    .doc-root:not(.heading-hl-none) .doc-body .doc-hl-neutral {
      background-color: #f8fafc;
      color: #334155;
      border-left: 3.5pt solid #64748b;
    }

    .doc-root:not(.heading-hl-none) .doc-body .doc-hl-primary {
      background-color: color-mix(in srgb, var(--doc-primary) 10%, #ffffff);
      color: var(--doc-primary);
      border-left: 3.5pt solid var(--doc-primary);
    }

    .doc-root:not(.heading-hl-none) .doc-body .doc-hl-accent {
      background-color: color-mix(in srgb, var(--doc-accent) 10%, #ffffff);
      color: var(--doc-primary);
      border-left: 3.5pt solid var(--doc-accent);
    }

    .doc-root.heading-hl-solid .doc-body h1.doc-hl-custom code {
      background-color: rgba(255, 255, 255, 0.2);
      color: #ffffff;
    }

    ${buildHeadingNumberingCss(fm.heading_numbering, docLang)}

    .doc-body p {
      margin: 0 0 3.5mm 0;
      text-align: left;
      orphans: 3;
      widows: 3;
    }

    .doc-body ul,
    .doc-body ol {
      margin: 0 0 4mm 0;
      padding-left: 7mm;
    }

    .doc-body ul {
      list-style-type: disc;
      list-style-position: outside;
    }

    .doc-body ul ul {
      list-style-type: circle;
    }

    .doc-body ul ul ul {
      list-style-type: square;
    }

    .doc-body ol {
      list-style-type: decimal;
      list-style-position: outside;
    }

    .doc-body ol ol {
      list-style-type: lower-alpha;
    }

    .doc-body ul.contains-task-list {
      list-style-type: none;
      padding-left: 2mm;
    }

    .doc-body li {
      margin-bottom: 1.2mm;
    }

    .doc-body hr {
      border: none;
      border-top: 0.75pt solid var(--doc-border);
      margin: 6mm 0;
    }

    .doc-body a {
      color: var(--doc-accent);
      text-decoration: underline;
      overflow-wrap: anywhere;
      word-break: normal;
    }

    .doc-body img {
      display: inline-block;
      vertical-align: middle;
      max-width: 100%;
      max-height: ${maxImageHeight};
      width: auto;
      height: auto;
      object-fit: contain;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .doc-asset-placeholder {
      display: block;
      width: 100%;
      height: 48mm;
      max-width: 100%;
      max-height: ${maxPlaceholderHeight};
      margin: 0 0 3.5mm 0;
      padding: 4mm;
      border: 1.5pt dashed var(--doc-border);
      border-radius: 2mm;
      background-color: var(--doc-bg-subtle);
      color: var(--doc-muted);
      text-align: center;
      overflow: hidden;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .doc-asset-placeholder-inline {
      display: inline-block;
      vertical-align: middle;
      margin: 0;
    }

    .doc-body td .doc-asset-placeholder,
    .doc-body th .doc-asset-placeholder {
      display: block;
      margin: 1mm 0;
      height: 32mm;
    }

    .doc-asset-placeholder-inner {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 1.5mm;
      width: 100%;
      height: 100%;
      max-width: 100%;
      pointer-events: none;
    }

    .doc-asset-placeholder-icon {
      width: 8mm;
      height: 8mm;
      color: var(--doc-muted);
      opacity: 0.75;
      flex-shrink: 0;
    }

    .doc-asset-placeholder-name {
      font-family: var(--doc-font-mono);
      font-size: 8.5pt;
      font-weight: 600;
      color: var(--doc-text);
      max-width: 100%;
      overflow-wrap: anywhere;
      line-height: 1.35;
    }

    .doc-asset-placeholder-hint {
      font-family: var(--doc-font-sans);
      font-size: 7.5pt;
      color: var(--doc-muted);
      line-height: 1.3;
    }

    .page-break {
      break-before: page;
      page-break-before: always;
      height: 0;
      margin: 0;
      padding: 0;
      border: 0;
      font-size: 0;
      line-height: 0;
      overflow: hidden;
    }

    /* 章中扉 (.doc-chapter-cover) は page: chapter; break-before: page; で単独改ページするため、
       直前の .page-break を無効化して完全白紙ページの挟まりを防ぐ (#242) */
    .page-break:has(+ .doc-chapter-cover) {
      display: none;
      break-before: auto;
      page-break-before: auto;
    }

    .doc-body table {
      width: 100%;
      max-width: 100%;
      border-collapse: collapse;
      margin: 4.5mm 0;
      font-size: 9pt;
      break-inside: auto;
    }

    .doc-body table.doc-table-fixed-cols {
      table-layout: fixed;
    }

    .doc-body table.doc-table-fixed-cols th,
    .doc-body table.doc-table-fixed-cols td {
      overflow-wrap: break-word;
      word-break: break-word;
    }

    .doc-body thead {
      display: table-header-group;
      break-inside: avoid;
      page-break-inside: avoid;
      break-after: avoid;
      page-break-after: avoid;
    }

    .doc-body tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .doc-body th,
    .doc-body td {
      border: 0.5pt solid var(--doc-border);
      padding: 2.2mm 3mm;
      text-align: left;
      vertical-align: top;
      overflow-wrap: anywhere;
      word-break: normal;
    }

    .doc-body th[align="center"],
    .doc-body td[align="center"] {
      text-align: center;
    }

    .doc-body th[align="right"],
    .doc-body td[align="right"] {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }

    .doc-body thead th {
      background-color: var(--doc-primary);
      color: #ffffff;
      font-weight: 600;
    }

    .theme-minimal .doc-body thead th {
      background-color: var(--doc-bg-subtle);
      color: var(--doc-primary);
      border-bottom: 1.2pt solid var(--doc-primary);
    }

    .doc-body tbody tr:nth-child(even) {
      background-color: var(--doc-bg-subtle);
    }

    .doc-body blockquote {
      margin: 4mm 0;
      padding: 2.5mm 4mm;
      border-left: 2.5pt solid var(--doc-border);
      background-color: var(--doc-bg-subtle);
      color: var(--doc-muted);
      break-inside: avoid;
    }

    .callout {
      margin: 4.5mm 0;
      padding: 3mm 4mm;
      border-radius: 1.5mm;
      border-left: 3pt solid #3b82f6;
      background-color: #eff6ff;
      break-inside: auto;
      page-break-inside: auto;
    }

    .callout[data-split-to] {
      margin-bottom: 0;
      padding-bottom: 0 !important;
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
      orphans: 1;
      widows: 1;
    }

    .callout[data-split-from] {
      margin-top: 0;
      border-top-left-radius: 0;
      border-top-right-radius: 0;
    }

    .callout-title {
      font-family: var(--doc-font-heading);
      font-size: 8.5pt;
      font-weight: 700;
      letter-spacing: 0.04em;
      margin-bottom: 1.5mm;
      color: #1d4ed8;
      break-after: avoid;
      page-break-after: avoid;
    }

    .callout-title:last-child {
      margin-bottom: 0;
    }

    .callout-title code {
      font-size: 8pt;
    }

    .callout-body p:last-child {
      margin-bottom: 0;
    }

    .callout-warning {
      border-left-color: #d97706;
      background-color: #fffbeb;
    }

    .callout-warning .callout-title {
      color: #b45309;
    }

    .callout-tip {
      border-left-color: #0d9488;
      background-color: #f0fdfa;
    }

    .callout-tip .callout-title {
      color: #0f766e;
    }

    .callout-important {
      border-left-color: #7c3aed;
      background-color: #f5f3ff;
    }

    .callout-important .callout-title {
      color: #6d28d9;
    }

    .callout-caution {
      border-left-color: #dc2626;
      background-color: #fef2f2;
    }

    .callout-caution .callout-title {
      color: #991b1b;
    }

    .callout-summary {
      border-left-color: #0891b2;
      background-color: #ecfeff;
    }

    .callout-summary .callout-title {
      color: #155e75;
    }

    .callout-success {
      border-left-color: #16a34a;
      background-color: #f0fdf4;
    }

    .callout-success .callout-title {
      color: #15803d;
    }

    .doc-body code {
      font-family: var(--doc-font-mono);
      font-size: 8.5pt;
      color: var(--doc-text);
      background-color: var(--doc-bg-subtle);
      border: 0.5pt solid var(--doc-border);
      padding: 0.3mm 1.2mm;
      border-radius: 1mm;
    }

    .doc-body thead th code {
      background-color: rgba(255, 255, 255, 0.18);
      color: #ffffff;
      border-color: rgba(255, 255, 255, 0.32);
    }

    .theme-minimal .doc-body thead th code {
      background-color: rgba(0, 0, 0, 0.06);
      color: var(--doc-primary);
      border-color: var(--doc-border);
    }

    .code-block-wrapper {
      margin: 4.5mm 0;
      border: 0.5pt solid var(--doc-border);
      border-radius: 1.5mm;
      background-color: #f8fafc;
      overflow: visible;
      box-decoration-break: slice;
      -webkit-box-decoration-break: slice;
      break-inside: auto;
      page-break-inside: auto;
    }

    .code-block-wrapper:empty,
    .doc-body pre:empty {
      display: none;
    }

    .doc-body pre[data-split-to]:has(> code:empty),
    .doc-body pre[data-split-from]:has(> code:empty) {
      display: none;
    }

    .code-block-wrapper[data-split-to] {
      margin-bottom: 0;
      border-bottom: none;
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
    }

    .code-block-wrapper[data-split-from]:not(:has(> .code-block-header)) {
      margin-top: 0;
      border-top: none;
      border-top-left-radius: 0;
      border-top-right-radius: 0;
    }

    .code-block-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      background-color: #e2e8f0;
      color: #334155;
      padding: 1.5mm 3mm;
      font-family: var(--doc-font-mono);
      font-size: 7.5pt;
      border-bottom: 0.5pt solid var(--doc-border);
      border-top-left-radius: calc(1.5mm - 0.5pt);
      border-top-right-radius: calc(1.5mm - 0.5pt);
      break-inside: avoid;
      page-break-inside: avoid;
      break-after: avoid;
      page-break-after: avoid;
    }

    .code-lang {
      font-weight: 700;
    }

    .code-filename {
      opacity: 0.85;
    }

    .doc-body pre {
      margin: 0;
      padding: 3mm 3.5mm;
      background-color: #f8fafc;
      overflow: visible;
      white-space: pre-wrap;
      overflow-wrap: break-word;
      word-break: break-word;
      orphans: 3;
      widows: 3;
      box-decoration-break: slice;
      -webkit-box-decoration-break: slice;
      break-inside: auto;
      page-break-inside: auto;
    }

    .code-block-wrapper > pre {
      border-bottom-left-radius: calc(1.5mm - 0.5pt);
      border-bottom-right-radius: calc(1.5mm - 0.5pt);
    }

    .code-block-wrapper > pre > code {
      break-before: avoid;
      page-break-before: avoid;
    }

    /* 分割直前の断片に padding-bottom を強制すると、Paged.js の removeOverflow 後に
       box-decoration-break: slice で未確保だった下余白分だけ末尾行が次カラム
       （ページ外のクリップ領域）へ押し出され、widows 指定で数行まとめて欠落するため
       padding-bottom: 0 と orphans/widows: 1 で再配置による行欠落を防ぐ */
    .code-block-wrapper[data-split-to] > pre,
    .doc-body pre[data-split-to] {
      margin-bottom: 0;
      padding-bottom: 0 !important;
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
      orphans: 1;
      widows: 1;
    }

    .doc-body pre[data-split-from] {
      margin-top: 0;
      padding-top: 3mm !important;
      border-top-left-radius: 0;
      border-top-right-radius: 0;
    }

    /* highlight.js/styles/github.css の pre code.hljs { overflow-x: auto } は
       Blink のマルチカラム組版で code を分割不可（monolithic）にし、
       ヘッダーのみの空枠ページを生むため overflow: visible で明示的に上書きする */
    .doc-body pre code,
    .doc-body pre code.hljs {
      display: block;
      overflow: visible;
      overflow-x: visible;
      overflow-y: visible;
      background: transparent;
      border: none;
      padding: 0;
      font-size: 8.2pt;
      line-height: 1.55;
      break-inside: auto;
      page-break-inside: auto;
    }

    /* Paged.js の words() は <pre><code> 配下の改行+次行インデントを単語分割できず
       ページ境界で残り行が消失するため、各行を独立したブロック要素として描画する */
    .doc-body pre code .code-line {
      display: block;
      min-height: 1.55em;
    }

    /* 幅の広い KaTeX ディスプレイ数式（行列・長い分数など）がページ右端を突き抜けたり
       Paged.js の水平 overflow 判定を誤発火させたりしないよう水平方向を安全に収容する。
       overflow-y は visible を維持し、背の高い積分記号や添字の上下クリップを避ける */
    .katex-display {
      margin: 4mm 0;
      max-width: 100%;
      overflow-x: hidden;
      overflow-x: clip;
      overflow-y: visible;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .katex-display > .katex {
      max-width: 100%;
    }

    .footnotes {
      margin-top: 10mm;
      padding-top: 4mm;
      border-top: 0.5pt solid var(--doc-border);
      font-size: 8.5pt;
      color: var(--doc-muted);
    }${pageFootnoteCss}
  `;
}

export function buildBadgeCss(): string {
  return `/* 特定単語バッジ */
    .doc-badge {
      display: inline-block;
      padding: 0.4mm 2mm;
      margin: 0 0.8mm;
      border-radius: 1mm;
      font-family: var(--doc-font-heading);
      font-size: 7.8pt;
      font-weight: 700;
      line-height: 1.3;
      vertical-align: baseline;
      letter-spacing: 0.02em;
    }

    .doc-badge-critical {
      background-color: #9f1239;
      color: #ffffff;
    }

    .doc-badge-high {
      background-color: #ea580c;
      color: #ffffff;
    }

    .doc-badge-medium {
      background-color: #d97706;
      color: #ffffff;
    }

    .doc-badge-low {
      background-color: #16a34a;
      color: #ffffff;
    }

    .doc-badge-info {
      background-color: #2563eb;
      color: #ffffff;
    }

    .doc-badge-scoping {
      background-color: #7c3aed;
      color: #ffffff;
    }

    .doc-badge-active {
      background-color: #0284c7;
      color: #ffffff;
    }

    .doc-badge-draft {
      background-color: #64748b;
      color: #ffffff;
    }

    .doc-badge-final {
      background-color: #059669;
      color: #ffffff;
    }

    .doc-badge-closed {
      background-color: #334155;
      color: #ffffff;
    }

    .doc-badge-open {
      background-color: #dc2626;
      color: #ffffff;
    }

    .doc-badge-in-progress {
      background-color: #ca8a04;
      color: #ffffff;
    }

    .doc-badge-awaiting-retest {
      background-color: #1d4ed8;
      color: #ffffff;
    }

    .doc-badge-fixed {
      background-color: #15803d;
      color: #ffffff;
    }

    .doc-badge-partially-fixed {
      background-color: #65a30d;
      color: #ffffff;
    }

    .doc-badge-risk-accepted {
      background-color: #6b7280;
      color: #ffffff;
    }

    .doc-badge-not-retested {
      background-color: #ffffff;
      color: #475569;
      border: 0.5pt solid #94a3b8;
    }

    .doc-badge-generic {
      background-color: #e2e8f0;
      color: #334155;
      border: 0.5pt solid #cbd5e1;
    }`;
}

export function buildColorBarCss(): string {
  return `/* カラーバー（割合積み上げ棒） */
    .doc-colorbar {
      margin: 4.5mm 0;
      padding: 3mm 3.5mm;
      border: 0.5pt solid var(--doc-border);
      border-radius: 1.5mm;
      background-color: var(--doc-bg-subtle);
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .doc-colorbar-track {
      display: flex;
      flex-direction: row;
      flex-wrap: nowrap;
      width: 100%;
      height: 7.5mm;
      border-radius: 1.2mm;
      overflow: hidden;
      background-color: #e2e8f0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .doc-colorbar-segment {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100%;
      min-width: 0;
      overflow: hidden;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .doc-colorbar-segment + .doc-colorbar-segment {
      border-left: 0.5pt solid rgba(255, 255, 255, 0.78);
    }

    .doc-colorbar-segment-label {
      padding: 0 1mm;
      font-family: var(--doc-font-heading);
      font-size: 7.2pt;
      font-weight: 700;
      line-height: 1;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .doc-colorbar-empty {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 100%;
      font-size: 7.5pt;
      color: var(--doc-muted);
    }

    .doc-colorbar-legend {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 1.5mm 4mm;
      margin-top: 2.5mm;
      font-size: 8pt;
      line-height: 1.35;
      color: var(--doc-text);
    }

    .doc-colorbar-legend-item {
      display: inline-flex;
      align-items: center;
      gap: 1.2mm;
      white-space: nowrap;
    }

    .doc-colorbar-swatch {
      display: inline-block;
      width: 2.6mm;
      height: 2.6mm;
      border-radius: 0.6mm;
      flex-shrink: 0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .doc-colorbar-legend-label {
      font-weight: 600;
      color: var(--doc-text);
    }

    .doc-colorbar-legend-value {
      font-variant-numeric: tabular-nums;
      color: var(--doc-muted);
    }

    .doc-colorbar-total {
      margin-left: auto;
      font-size: 7.5pt;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: var(--doc-muted);
    }`;
}

export function buildCardCss(): string {
  return `/* カードブロック（サマリー／KPIカード） */
    .doc-cards {
      display: grid;
      gap: 3mm;
      margin: 4.5mm 0;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .doc-cards-cols-2 {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .doc-cards-cols-3 {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }

    .doc-cards-cols-4 {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }

    .doc-card {
      display: flex;
      flex-direction: column;
      gap: 1.2mm;
      min-width: 0;
      padding: 3mm 3.5mm;
      border: 0.5pt solid var(--doc-border);
      border-top: 2.5pt solid var(--card-accent, var(--doc-accent));
      border-radius: 1.5mm;
      background-color: var(--doc-bg-subtle);
      break-inside: avoid;
      page-break-inside: avoid;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .doc-card-label {
      font-family: var(--doc-font-heading);
      font-size: 7.8pt;
      font-weight: 600;
      line-height: 1.3;
      color: var(--doc-muted);
      overflow-wrap: anywhere;
    }

    .doc-card-value {
      font-family: var(--doc-font-heading);
      font-size: 15pt;
      font-weight: 700;
      line-height: 1.2;
      font-variant-numeric: tabular-nums;
      color: var(--card-accent, var(--doc-primary));
      overflow-wrap: anywhere;
    }

    .doc-card-note {
      font-size: 7.5pt;
      line-height: 1.35;
      color: var(--doc-muted);
      overflow-wrap: anywhere;
    }

    .doc-card-accent-critical {
      --card-accent: #9f1239;
      background-color: #fff1f2;
    }

    .doc-card-accent-high {
      --card-accent: #ea580c;
      background-color: #fff7ed;
    }

    .doc-card-accent-medium,
    .doc-card-accent-warning {
      --card-accent: #d97706;
      background-color: #fffbeb;
    }

    .doc-card-accent-low,
    .doc-card-accent-success {
      --card-accent: #16a34a;
      background-color: #f0fdf4;
    }

    .doc-card-accent-info {
      --card-accent: #2563eb;
      background-color: #eff6ff;
    }

    .doc-card-accent-primary {
      --card-accent: var(--doc-primary);
    }

    .doc-card-accent-accent {
      --card-accent: var(--doc-accent);
    }

    .doc-card-accent-neutral {
      --card-accent: #64748b;
    }

    .doc-card-accent-none {
      border-top-width: 0.5pt;
      border-top-color: var(--doc-border);
      --card-accent: var(--doc-primary);
    }`;
}

export function buildChartCss(): string {
  return `/* 円グラフ／ドーナツグラフ（純SVGベクター） */
    .doc-chart {
      margin: 4.5mm 0;
      padding: 3.5mm 4mm;
      border: 0.5pt solid var(--doc-border);
      border-radius: 1.5mm;
      background-color: var(--doc-bg-subtle);
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .doc-chart-title {
      font-family: var(--doc-font-heading);
      font-size: 9pt;
      font-weight: 700;
      color: var(--doc-primary);
      margin-bottom: 2.5mm;
    }

    .doc-chart-body {
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: 6mm;
    }

    .doc-chart-svg {
      width: 44mm;
      height: 44mm;
      flex-shrink: 0;
      display: block;
      font-family: var(--doc-font-heading);
    }

    .doc-chart-legend {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 1.5mm;
      font-size: 8.2pt;
      line-height: 1.35;
      color: var(--doc-text);
    }

    .doc-chart-legend-item {
      display: flex;
      align-items: center;
      gap: 2mm;
    }

    .doc-chart-swatch {
      display: inline-block;
      width: 2.8mm;
      height: 2.8mm;
      border-radius: 0.6mm;
      flex-shrink: 0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .doc-chart-legend-label {
      flex: 1;
      min-width: 0;
      font-weight: 600;
      color: var(--doc-text);
      overflow-wrap: anywhere;
    }

    .doc-chart-legend-value {
      flex-shrink: 0;
      font-variant-numeric: tabular-nums;
      color: var(--doc-muted);
      white-space: nowrap;
    }

    .doc-chart-total {
      margin-top: 1mm;
      padding-top: 1.5mm;
      border-top: 0.5pt solid var(--doc-border);
      display: flex;
      justify-content: space-between;
      font-size: 8pt;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      color: var(--doc-primary);
    }`;
}

export interface BuildCoverCssParams {
  fullPageHeight: string;
  coverLineBreak: "auto" | "strict";
  coverWordBreak: "normal" | "auto-phrase";
}

export function buildCoverCss(params: BuildCoverCssParams): string {
  const { fullPageHeight, coverLineBreak, coverWordBreak } = params;
  const coverImageCss = `
      .doc-cover.has-cover-image {
        position: relative;
        background-color: transparent !important;
        border-left: none !important;
        padding: 24mm 22mm;
      }
      .doc-cover .cover-bg-img {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        z-index: 0;
      }
      .doc-cover.has-cover-image .cover-inner {
        position: relative;
        z-index: 2;
        height: 100%;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 0;
      }
      .doc-cover.has-cover-image .cover-top {
        min-height: 14mm;
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 6mm;
      }
      .doc-cover.has-cover-image .cover-center {
        display: flex;
        flex-direction: column;
        gap: 5mm;
        max-width: 78%;
        margin: auto 0;
        padding-top: 8mm;
      }
      .doc-cover.has-cover-image .cover-accent-bar {
        display: none;
      }
      .doc-cover.has-cover-image .cover-title {
        font-size: 22pt;
      }
      .doc-cover.has-cover-image .cover-recipient {
        margin-top: 6mm;
      }
      .doc-cover.has-cover-image .cover-meta {
        margin-top: 0;
        padding-top: 5mm;
        max-width: 65%;
      }
      .doc-cover.has-cover-image.cover-overlay-light-fade .cover-title,
      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-title {
        color: var(--doc-primary);
      }
      .doc-cover.has-cover-image.cover-overlay-light-fade .cover-subtitle,
      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-subtitle {
        color: #334155;
        opacity: 1;
      }
      .doc-cover.has-cover-image.cover-overlay-light-fade .cover-recipient,
      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-recipient {
        color: #0f172a;
        opacity: 1;
      }
      .doc-cover.has-cover-image.cover-overlay-light-fade .cover-author,
      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-author {
        color: #1e293b;
        opacity: 1;
      }
      .doc-cover.has-cover-image.cover-overlay-light-fade .cover-date,
      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-date {
        color: #475569;
        opacity: 1;
      }
      .doc-cover.has-cover-image.cover-overlay-light-fade .cover-meta,
      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-meta {
        border-top: 0.5pt solid rgba(15, 23, 42, 0.16);
      }
      .doc-cover.has-cover-image.cover-overlay-light-fade .cover-confidential,
      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-confidential {
        color: #0f172a;
        border-color: rgba(15, 23, 42, 0.72);
        background-color: #ffffff;
      }
      .doc-cover.has-cover-image.cover-overlay-dark-fade .cover-title,
      .doc-cover.has-cover-image.cover-overlay-none .cover-title {
        color: #ffffff;
        text-shadow: 0 1px 4px rgba(0, 0, 0, 0.28);
      }
      .doc-cover.has-cover-image.cover-overlay-dark-fade .cover-subtitle,
      .doc-cover.has-cover-image.cover-overlay-dark-fade .cover-recipient,
      .doc-cover.has-cover-image.cover-overlay-dark-fade .cover-author,
      .doc-cover.has-cover-image.cover-overlay-dark-fade .cover-date,
      .doc-cover.has-cover-image.cover-overlay-none .cover-subtitle,
      .doc-cover.has-cover-image.cover-overlay-none .cover-recipient,
      .doc-cover.has-cover-image.cover-overlay-none .cover-author,
      .doc-cover.has-cover-image.cover-overlay-none .cover-date {
        color: #f8fafc;
        opacity: 0.95;
        text-shadow: 0 1px 3px rgba(0, 0, 0, 0.30);
      }
      .doc-cover.has-cover-image.cover-overlay-dark-fade .cover-meta,
      .doc-cover.has-cover-image.cover-overlay-none .cover-meta {
        border-top: 0.5pt solid rgba(255, 255, 255, 0.26);
      }
      .doc-cover.has-cover-image.cover-overlay-dark-fade .cover-confidential,
      .doc-cover.has-cover-image.cover-overlay-none .cover-confidential {
        color: #ffffff;
        border-color: rgba(255, 255, 255, 0.85);
        background-color: rgba(15, 23, 42, 0.88);
        text-shadow: 0 1px 2px rgba(0, 0, 0, 0.30);
      }
    `;

  return `.doc-cover {
      page: cover;
      break-after: page;
      break-inside: avoid;
      page-break-inside: avoid;
      width: 100%;
      height: ${fullPageHeight};
      max-height: 100%;
      overflow: hidden;
      background-color: var(--doc-cover-bg);
      color: var(--doc-cover-text);
      display: flex;
      flex-direction: column;
      justify-content: center;
      padding: 24mm 22mm;
    }

    .theme-minimal .doc-cover {
      border-left: 6mm solid var(--doc-primary);
    }

    ${coverImageCss}

    .cover-inner {
      height: 100%;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 0;
    }

    .cover-top {
      min-height: 14mm;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 6mm;
    }

    .cover-confidential {
      margin-left: auto;
      font-family: var(--doc-font-heading);
      font-size: 11pt;
      font-weight: 700;
      line-height: 1.2;
      letter-spacing: 0.12em;
      text-indent: 0.12em;
      padding: 1.8mm 4.5mm;
      color: var(--doc-cover-text);
      border: 1pt solid currentColor;
      border-radius: 0;
      white-space: nowrap;
      flex-shrink: 0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .cover-center {
      display: flex;
      flex-direction: column;
      gap: 6mm;
      margin: auto 0;
      padding-top: 8mm;
    }

    .cover-logo img {
      display: block;
      height: 18mm;
      width: auto;
      max-height: 18mm;
      max-width: 60mm;
      object-fit: contain;
    }

    .cover-accent-bar {
      width: 24mm;
      height: 1.5mm;
      background-color: var(--doc-cover-accent);
    }

    .cover-title {
      font-family: var(--doc-font-heading);
      font-size: 26pt;
      font-weight: 700;
      line-height: 1.3;
      margin: 0;
      color: var(--doc-cover-text);
      overflow-wrap: break-word;
      line-break: ${coverLineBreak};
      word-break: ${coverWordBreak};
    }

    .cover-subtitle {
      font-size: 13pt;
      line-height: 1.5;
      margin: 0;
      opacity: 0.86;
      overflow-wrap: break-word;
      line-break: ${coverLineBreak};
      word-break: ${coverWordBreak};
    }

    .cover-recipient {
      margin-top: 10mm;
      font-size: 13pt;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: var(--doc-cover-text);
      opacity: 0.95;
    }

    .cover-meta {
      margin-top: 0;
      padding-top: 6mm;
      border-top: 0.5pt solid rgba(255, 255, 255, 0.28);
      font-size: 10.5pt;
      line-height: 1.8;
    }

    .theme-minimal .cover-meta {
      border-top-color: var(--doc-border);
    }

    .cover-author {
      font-weight: 600;
    }

    .cover-date {
      opacity: 0.8;
    }`;
}

export function buildTocCss(tocInFrontZone: boolean): string {
  return `.doc-toc {
      page: ${tocInFrontZone ? "zone-front" : "toc"};
      break-after: page;
    }

    .doc-frontmatter {
      page: frontmatter;
      break-before: page;
      break-after: page;
    }

    .toc-heading {
      font-family: var(--doc-font-heading);
      font-size: 18pt;
      font-weight: 700;
      color: var(--doc-primary);
      border-bottom: 1.5pt solid var(--doc-primary);
      padding-bottom: 3mm;
      margin: 0 0 8mm 0;
    }

    .toc-list {
      list-style: none;
      margin: 0;
      padding: 0;
    }

    .toc-item {
      margin: 2.2mm 0;
      break-inside: avoid;
    }

    .toc-level-1 {
      font-weight: 700;
      font-size: 10.5pt;
      margin-top: 4mm;
    }

    .toc-level-2 {
      padding-left: 6mm;
      font-size: 9.5pt;
    }

    .toc-level-3 {
      padding-left: 12mm;
      font-size: 9pt;
      color: var(--doc-muted);
    }

    .toc-link {
      display: flex;
      align-items: baseline;
      width: 100%;
      text-decoration: none;
      color: inherit;
    }

    .toc-text {
      flex-shrink: 1;
      padding-right: 1.5mm;
    }

    .toc-text .doc-badge {
      font-size: 6.8pt;
      padding: 0.2mm 1.4mm;
      margin: 0 1.2mm 0 0;
      vertical-align: 0.5pt;
    }

    .toc-dots {
      flex: 1;
      min-width: 8mm;
      border-bottom: 1pt dotted var(--doc-border);
      margin: 0 1.5mm;
      transform: translateY(-2pt);
    }

    .toc-page-num {
      flex-shrink: 0;
      font-variant-numeric: tabular-nums;
      color: var(--doc-muted);
      min-width: 1.5em;
      text-align: right;
    }

    .toc-empty {
      color: var(--doc-muted);
      font-size: 9.5pt;
    }`;
}
