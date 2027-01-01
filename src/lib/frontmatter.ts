import yaml from "js-yaml";
import { parseSafeYamlRecord } from "./yaml-safe";
import {
  compactZonePageNumberingOverrides,
  DEFAULT_ZONE_PAGE_NUMBERING,
  DOCUMENT_ZONE_KINDS,
  resolveZonePageNumberingConfig,
  sanitizeZonePagePrefix,
  type ZonePageNumberingOverrides,
  type ZonePageNumberingRule,
  type ZonePageStartMode,
} from "./page-numbering";
import {
  ConfidentialMode,
  CoverOverlayMode,
  DEFAULT_FRONTMATTER,
  DocumentFrontmatter,
  DocumentLang,
  DocumentTheme,
  FontFamilyOption,
  FootnotePlacement,
  getDefaultLineHeight,
  HeadingHighlightMode,
  HeadingNumberingMode,
  LogoPosition,
  PageNumberMode,
  PageNumberStyle,
  PageOrientation,
  PageSize,
  ParsedDocument,
  resolveDocumentLang,
  TocDepth,
} from "@/types/document";

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const HEX_COLOR_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const VALID_DOCUMENT_LANGS: readonly DocumentLang[] = ["ja", "en"];
const VALID_PAGE_SIZES: PageSize[] = ["A4", "A5", "B5", "Letter"];
const VALID_ORIENTATIONS: PageOrientation[] = ["portrait", "landscape"];
const VALID_THEMES: DocumentTheme[] = ["business", "technical", "minimal"];
const VALID_FONT_FAMILIES: FontFamilyOption[] = ["theme", "sans", "serif"];
const VALID_HEADING_HIGHLIGHT_MODES: HeadingHighlightMode[] = [
  "none",
  "tinted",
  "solid",
];
const VALID_HEADING_NUMBERING_MODES: readonly HeadingNumberingMode[] = [
  "none",
  "decimal",
  "chapter",
  "chapter-section",
];
const VALID_COVER_OVERLAY_MODES: CoverOverlayMode[] = [
  "light-fade",
  "dark-fade",
  "none",
  "none-dark",
];
const VALID_CONFIDENTIAL_MODES: ConfidentialMode[] = [
  "none",
  "standard",
  "strict",
];
const VALID_LOGO_POSITIONS: LogoPosition[] = [
  "cover-only",
  "header-only",
  "cover-and-header",
];
const VALID_PAGE_NUMBER_STYLES: readonly PageNumberStyle[] = ["none", "decimal", "lower-roman", "upper-roman"];
const VALID_PAGE_NUMBER_MODES: readonly PageNumberMode[] = ["body-reset", "continuous"];
const VALID_FOOTNOTE_PLACEMENTS: readonly FootnotePlacement[] = ["footnote", "endnote"];

function asString(value: unknown, fallback: string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

function asHexColor(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return "";
  return HEX_COLOR_REGEX.test(trimmed) ? trimmed : fallback;
}

function asClampedNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return Math.round(clamped * 10) / 10;
}

function asDocumentLang(value: unknown): DocumentLang | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return VALID_DOCUMENT_LANGS.includes(normalized as DocumentLang)
    ? (normalized as DocumentLang)
    : undefined;
}

function asHeadingNumberingMode(value: unknown): HeadingNumberingMode {
  if (value === false) return "none";
  if (value === true) return "decimal";
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "false") return "none";
    if (normalized === "true") return "decimal";
    if (
      VALID_HEADING_NUMBERING_MODES.includes(
        normalized as HeadingNumberingMode
      )
    ) {
      return normalized as HeadingNumberingMode;
    }
  }
  return DEFAULT_FRONTMATTER.heading_numbering;
}

function asPageNumberStyle(
  value: unknown,
  fallback: PageNumberStyle = "none"
): PageNumberStyle {
  if (value === false) return "none";
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "false") return "none";
    if (v === "roman") return "lower-roman";
    if (v === "arabic") return "decimal";
    if (VALID_PAGE_NUMBER_STYLES.includes(v as PageNumberStyle)) return v as PageNumberStyle;
  }
  return fallback;
}

function asPageNumberMode(value: unknown): PageNumberMode {
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (VALID_PAGE_NUMBER_MODES.includes(v as PageNumberMode)) return v as PageNumberMode;
  }
  return DEFAULT_FRONTMATTER.page_number_mode;
}

function asFootnotePlacement(value: unknown): FootnotePlacement {
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (VALID_FOOTNOTE_PLACEMENTS.includes(v as FootnotePlacement)) {
      return v as FootnotePlacement;
    }
  }
  return DEFAULT_FRONTMATTER.footnote_placement;
}

function asClampedInt(value: unknown, min: number, max: number, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? Math.min(max, Math.max(min, Math.trunc(num))) : fallback;
}

function asZoneStartMode(value: unknown, fallback: ZonePageStartMode): ZonePageStartMode {
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "restart" || v === "continue") return v;
  }
  return fallback;
}

function asZonePageNumbering(value: unknown): ZonePageNumberingOverrides | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const overrides: ZonePageNumberingOverrides = {};
  for (const zone of DOCUMENT_ZONE_KINDS) {
    const entry = record[zone];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rawRule = entry as Record<string, unknown>;
    const def = DEFAULT_ZONE_PAGE_NUMBERING[zone];
    const parsed: Partial<ZonePageNumberingRule> = {
      style: asPageNumberStyle(rawRule.style, def.style),
      startMode: asZoneStartMode(rawRule.startMode ?? rawRule.start_mode, def.startMode),
      start: asClampedInt(rawRule.start, 1, 9999, def.start),
      prefix: sanitizeZonePagePrefix(rawRule.prefix, def.prefix),
    };
    overrides[zone] = parsed;
  }
  return compactZonePageNumberingOverrides(resolveZonePageNumberingConfig(overrides));
}

export interface ParseMarkdownDocumentOptions {
  fallbackLang?: DocumentLang;
}

function normalizeFrontmatter(
  raw: Record<string, unknown>,
  fallbackLang: DocumentLang = "ja"
): DocumentFrontmatter {
  const lang = asDocumentLang(raw.lang);
  const resolvedLang = resolveDocumentLang(lang, fallbackLang);
  const defaultLineHeight = getDefaultLineHeight(resolvedLang);

  const pageSize = VALID_PAGE_SIZES.includes(raw.page_size as PageSize)
    ? (raw.page_size as PageSize)
    : DEFAULT_FRONTMATTER.page_size;

  const orientation = VALID_ORIENTATIONS.includes(
    raw.orientation as PageOrientation
  )
    ? (raw.orientation as PageOrientation)
    : DEFAULT_FRONTMATTER.orientation;

  const theme = VALID_THEMES.includes(raw.theme as DocumentTheme)
    ? (raw.theme as DocumentTheme)
    : DEFAULT_FRONTMATTER.theme;

  const headingHighlight = VALID_HEADING_HIGHLIGHT_MODES.includes(
    raw.heading_highlight as HeadingHighlightMode
  )
    ? (raw.heading_highlight as HeadingHighlightMode)
    : DEFAULT_FRONTMATTER.heading_highlight;

  const headingNumbering = asHeadingNumberingMode(raw.heading_numbering);

  const fontFamily = VALID_FONT_FAMILIES.includes(
    raw.font_family as FontFamilyOption
  )
    ? (raw.font_family as FontFamilyOption)
    : DEFAULT_FRONTMATTER.font_family;

  const coverOverlay = VALID_COVER_OVERLAY_MODES.includes(
    raw.cover_overlay as CoverOverlayMode
  )
    ? (raw.cover_overlay as CoverOverlayMode)
    : DEFAULT_FRONTMATTER.cover_overlay;

  const confidentialMode = VALID_CONFIDENTIAL_MODES.includes(
    raw.confidential_mode as ConfidentialMode
  )
    ? (raw.confidential_mode as ConfidentialMode)
    : DEFAULT_FRONTMATTER.confidential_mode;

  const logoPosition = VALID_LOGO_POSITIONS.includes(
    raw.logo_position as LogoPosition
  )
    ? (raw.logo_position as LogoPosition)
    : DEFAULT_FRONTMATTER.logo_position;

  const rawTocDepth = Number(raw.toc_depth);
  const tocDepth: TocDepth =
    rawTocDepth === 1 || rawTocDepth === 2 || rawTocDepth === 3
      ? rawTocDepth
      : DEFAULT_FRONTMATTER.toc_depth;

  const hasExplicitZonePageNumbering = Boolean(
    raw.zone_page_numbering &&
      typeof raw.zone_page_numbering === "object" &&
      !Array.isArray(raw.zone_page_numbering)
  );
  const zonePageNumbering = hasExplicitZonePageNumbering
    ? asZonePageNumbering(raw.zone_page_numbering)
    : undefined;
  const compressedExplicitZone =
    hasExplicitZonePageNumbering && zonePageNumbering === undefined;
  const frontmatterPageNumber: PageNumberStyle = compressedExplicitZone
    ? DEFAULT_ZONE_PAGE_NUMBERING.front.style
    : raw.frontmatter_page_number === undefined
      ? DEFAULT_FRONTMATTER.frontmatter_page_number
      : asPageNumberStyle(raw.frontmatter_page_number, "none");
  const pageNumberMode: PageNumberMode = compressedExplicitZone
    ? DEFAULT_ZONE_PAGE_NUMBERING.main.startMode === "continue"
      ? "continuous"
      : "body-reset"
    : asPageNumberMode(raw.page_number_mode);
  const bodyPageStart: number = compressedExplicitZone
    ? DEFAULT_ZONE_PAGE_NUMBERING.main.start
    : asClampedInt(
        raw.body_page_start,
        1,
        9999,
        DEFAULT_FRONTMATTER.body_page_start
      );

  return {
    title: asString(raw.title, DEFAULT_FRONTMATTER.title),
    subtitle: asString(raw.subtitle, DEFAULT_FRONTMATTER.subtitle),
    author: asString(raw.author, DEFAULT_FRONTMATTER.author),
    recipient: asString(raw.recipient, DEFAULT_FRONTMATTER.recipient),
    date: asString(raw.date, DEFAULT_FRONTMATTER.date),
    ...(lang ? { lang } : {}),
    page_size: pageSize,
    orientation,
    cover: asBoolean(raw.cover, DEFAULT_FRONTMATTER.cover),
    cover_image: asString(raw.cover_image, DEFAULT_FRONTMATTER.cover_image),
    cover_overlay: coverOverlay,
    back_cover: asBoolean(raw.back_cover, DEFAULT_FRONTMATTER.back_cover),
    back_cover_image: asString(
      raw.back_cover_image,
      DEFAULT_FRONTMATTER.back_cover_image
    ),
    back_cover_text: asString(
      raw.back_cover_text,
      DEFAULT_FRONTMATTER.back_cover_text
    ),
    toc: asBoolean(raw.toc, DEFAULT_FRONTMATTER.toc),
    toc_depth: tocDepth,
    theme,
    primary_color: asHexColor(
      raw.primary_color,
      DEFAULT_FRONTMATTER.primary_color
    ),
    accent_color: asHexColor(
      raw.accent_color,
      DEFAULT_FRONTMATTER.accent_color
    ),
    heading_highlight: headingHighlight,
    heading_numbering: headingNumbering,
    font_family: fontFamily,
    font_size: asClampedNumber(
      raw.font_size,
      9,
      12,
      DEFAULT_FRONTMATTER.font_size
    ),
    line_height: asClampedNumber(
      raw.line_height,
      1.4,
      2.0,
      defaultLineHeight
    ),
    confidential_mode: confidentialMode,
    confidential_label: asString(
      raw.confidential_label,
      DEFAULT_FRONTMATTER.confidential_label
    ),
    logo: asString(raw.logo, DEFAULT_FRONTMATTER.logo),
    logo_position: logoPosition,
    header_left: asString(raw.header_left, DEFAULT_FRONTMATTER.header_left),
    header_right: asString(raw.header_right, DEFAULT_FRONTMATTER.header_right),
    footer_left: asString(raw.footer_left, DEFAULT_FRONTMATTER.footer_left),
    footer_right: asString(raw.footer_right, DEFAULT_FRONTMATTER.footer_right),
    frontmatter_page_number: frontmatterPageNumber,
    page_number_mode: pageNumberMode,
    body_page_start: bodyPageStart,
    footnote_placement: asFootnotePlacement(raw.footnote_placement),
    ...(zonePageNumbering ? { zone_page_numbering: zonePageNumbering } : {}),
  };
}

export function parseMarkdownDocument(
  markdown: string,
  options: ParseMarkdownDocumentOptions = {}
): ParsedDocument {
  const fallbackLang = options.fallbackLang ?? "ja";
  const defaultFrontmatter: DocumentFrontmatter = {
    ...DEFAULT_FRONTMATTER,
    line_height: getDefaultLineHeight(fallbackLang),
  };

  const match = markdown.match(FRONTMATTER_REGEX);
  if (!match) {
    return {
      frontmatter: defaultFrontmatter,
      body: markdown,
      rawYaml: "",
      hasFrontmatter: false,
    };
  }

  const rawYaml = match[1];
  const body = markdown.slice(match[0].length);

  const record = parseSafeYamlRecord(rawYaml);
  if (record) {
    return {
      frontmatter: normalizeFrontmatter(record, fallbackLang),
      body,
      rawYaml,
      hasFrontmatter: true,
    };
  }

  return {
    frontmatter: defaultFrontmatter,
    body,
    rawYaml,
    hasFrontmatter: true,
  };
}

export function serializeFrontmatter(frontmatter: DocumentFrontmatter): string {
  const lang = asDocumentLang(frontmatter.lang);
  const hasExplicitZonePageNumbering = Boolean(
    frontmatter.zone_page_numbering &&
      typeof frontmatter.zone_page_numbering === "object" &&
      !Array.isArray(frontmatter.zone_page_numbering)
  );
  const zonePageNumbering = asZonePageNumbering(frontmatter.zone_page_numbering);
  const compressedExplicitZone =
    hasExplicitZonePageNumbering && zonePageNumbering === undefined;
  const ordered: DocumentFrontmatter = {
    title: frontmatter.title,
    subtitle: frontmatter.subtitle,
    author: frontmatter.author,
    recipient: frontmatter.recipient,
    date: frontmatter.date,
    ...(lang ? { lang } : {}),
    page_size: frontmatter.page_size,
    orientation: frontmatter.orientation,
    cover: frontmatter.cover,
    cover_image: frontmatter.cover_image,
    cover_overlay: frontmatter.cover_overlay,
    back_cover: frontmatter.back_cover,
    back_cover_image: frontmatter.back_cover_image,
    back_cover_text: frontmatter.back_cover_text,
    toc: frontmatter.toc,
    toc_depth: frontmatter.toc_depth,
    theme: frontmatter.theme,
    primary_color: frontmatter.primary_color,
    accent_color: frontmatter.accent_color,
    heading_highlight: frontmatter.heading_highlight,
    heading_numbering: frontmatter.heading_numbering,
    font_family: frontmatter.font_family,
    font_size: frontmatter.font_size,
    line_height: frontmatter.line_height,
    confidential_mode: frontmatter.confidential_mode,
    confidential_label: frontmatter.confidential_label,
    logo: frontmatter.logo,
    logo_position: frontmatter.logo_position,
    header_left: frontmatter.header_left,
    header_right: frontmatter.header_right,
    footer_left: frontmatter.footer_left,
    footer_right: frontmatter.footer_right,
    frontmatter_page_number: compressedExplicitZone
      ? DEFAULT_ZONE_PAGE_NUMBERING.front.style
      : frontmatter.frontmatter_page_number,
    page_number_mode: compressedExplicitZone
      ? DEFAULT_ZONE_PAGE_NUMBERING.main.startMode === "continue"
        ? "continuous"
        : "body-reset"
      : frontmatter.page_number_mode,
    body_page_start: compressedExplicitZone
      ? DEFAULT_ZONE_PAGE_NUMBERING.main.start
      : frontmatter.body_page_start,
    footnote_placement: asFootnotePlacement(frontmatter.footnote_placement),
    ...(zonePageNumbering ? { zone_page_numbering: zonePageNumbering } : {}),
  };

  const dumped = yaml.dump(ordered, {
    lineWidth: -1,
    quotingType: '"',
    forceQuotes: false,
  });

  return `---\n${dumped.trimEnd()}\n---\n`;
}

export function updateMarkdownFrontmatter(
  markdown: string,
  nextFrontmatter: DocumentFrontmatter
): string {
  const parsed = parseMarkdownDocument(markdown);
  const yamlBlock = serializeFrontmatter(nextFrontmatter);
  const cleanBody = parsed.body.replace(/^\r?\n/, "");
  return `${yamlBlock}\n${cleanBody}`;
}
