import type { Locale } from "@/lib/i18n";
import { compileMarkdownToHtml, resolveAssetSrc } from "@/lib/markdown";
import { buildPagedMediaCss } from "@/lib/paged-css";
import { resolvePrintDocumentTitle } from "@/lib/print-title";
import { resolveDocumentLang } from "@/types/document";

export interface BuildStandaloneHtmlOptions {
  locale?: Locale;
}

export interface StandaloneHtmlDocument {
  html: string;
  title: string;
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeStyleTagContent(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

const STANDALONE_WRAPPER_CSS = `
html,
body {
  margin: 0;
  padding: 0;
}

body {
  background: #e2e8f0;
  color: #0f172a;
  min-height: 100vh;
  padding: 24px 16px;
  box-sizing: border-box;
}

.doc-root {
  max-width: 210mm;
  margin: 0 auto;
  background: #ffffff;
  padding: 20mm 18mm;
  box-shadow: 0 4px 24px rgba(15, 23, 42, 0.12);
  box-sizing: border-box;
}

@media print {
  html,
  body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  .doc-root {
    max-width: none;
    margin: 0;
    padding: 0;
    background: transparent;
    box-shadow: none;
  }
}
`.trim();

export async function buildStandaloneHtmlDocument(
  markdown: string,
  assets: Record<string, string> = {},
  options: BuildStandaloneHtmlOptions = {}
): Promise<StandaloneHtmlDocument> {
  const locale: Locale = options.locale ?? "ja";
  const compiled = await compileMarkdownToHtml(markdown, assets, {
    locale,
    footnotePlacement: "endnote",
  });
  const fm = compiled.frontmatter;
  const docLang = resolveDocumentLang(fm.lang, locale);
  const title = resolvePrintDocumentTitle(markdown);

  const resolvedLogo = fm.logo ? resolveAssetSrc(fm.logo, assets) : "";
  const resolvedCover = fm.cover_image
    ? resolveAssetSrc(fm.cover_image, assets)
    : "";
  const resolvedBackCover = fm.back_cover_image
    ? resolveAssetSrc(fm.back_cover_image, assets)
    : "";

  const pagedCss = buildPagedMediaCss(
    { ...fm, footnote_placement: "endnote" },
    {
      logoUrl: resolvedLogo || undefined,
      coverImageUrl: resolvedCover || undefined,
      backCoverImageUrl: resolvedBackCover || undefined,
    },
    {
      locale,
      zones: compiled.zones,
      zoneNumbering: fm.zone_page_numbering,
    }
  );

  const combinedCss = escapeStyleTagContent(
    `${STANDALONE_WRAPPER_CSS}\n\n${pagedCss}`
  );

  const html = [
    "<!DOCTYPE html>",
    `<html lang="${docLang}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtmlText(title)}</title>`,
    "<style>",
    combinedCss,
    "</style>",
    "</head>",
    "<body>",
    compiled.html,
    "</body>",
    "</html>",
  ].join("\n");

  return { html, title };
}
