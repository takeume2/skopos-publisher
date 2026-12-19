import {
  BorderStyle,
  LineRuleType,
  PageOrientation as DocxPageOrientation,
  ShadingType,
  convertMillimetersToTwip,
  type IBorderOptions,
  type IPageMarginAttributes,
  type IPageSizeAttributes,
  type IShadingAttributesProperties,
} from "docx";
import {
  resolveDocumentLang,
  type DocumentFrontmatter,
  type DocumentLang,
  type DocumentTheme,
  type FontFamilyOption,
  type HeadingHighlightMode,
  type PageOrientation,
  type PageSize,
} from "@/types/document";
import type { Locale } from "@/lib/i18n";

export const DOCX_MARGIN_TOP_MM = 22;
export const DOCX_MARGIN_RIGHT_MM = 18;
export const DOCX_MARGIN_BOTTOM_MM = 22;
export const DOCX_MARGIN_LEFT_MM = 18;
export const DOCX_HEADER_DISTANCE_MM = 10;
export const DOCX_FOOTER_DISTANCE_MM = 10;

const PAGE_SIZE_TWIPS: Record<PageSize, { width: number; height: number }> = {
  A4: {
    width: Math.round(convertMillimetersToTwip(210)),
    height: Math.round(convertMillimetersToTwip(297)),
  },
  A5: {
    width: Math.round(convertMillimetersToTwip(148)),
    height: Math.round(convertMillimetersToTwip(210)),
  },
  B5: {
    width: Math.round(convertMillimetersToTwip(182)),
    height: Math.round(convertMillimetersToTwip(257)),
  },
  Letter: {
    width: 12240,
    height: 15840,
  },
};

export interface DocxPageLayout {
  size: IPageSizeAttributes;
  margin: IPageMarginAttributes;
  /** Usable horizontal content width in twips (accounting for orientation & margins). */
  contentWidthTwips: number;
  /** Usable horizontal content width in pixels at 96 DPI (15 twips = 1 px). */
  contentWidthPx: number;
}

export interface DocxThemeColors {
  primary: string;
  accent: string;
  accentSoft: string;
  text: string;
  muted: string;
  border: string;
  bgSubtle: string;
  link: string;
}

export interface DocxThemeFonts {
  body: string;
  heading: string;
  mono: string;
}

export interface DocxHeadingStyleSpec {
  sizeHalfPt: number;
  color: string;
  shading?: IShadingAttributesProperties;
  leftBorder?: IBorderOptions;
  bottomBorder?: IBorderOptions;
  spaceBeforeTwips: number;
  spaceAfterTwips: number;
}

export interface ResolvedDocxTheme {
  themeName: DocumentTheme;
  lang: DocumentLang;
  colors: DocxThemeColors;
  fonts: DocxThemeFonts;
  bodySizeHalfPt: number;
  lineSpacing: number;
  lineRule: (typeof LineRuleType)[keyof typeof LineRuleType];
  headingHighlight: HeadingHighlightMode;
  pageLayout: DocxPageLayout;
}

const THEME_BASE_COLORS: Record<DocumentTheme, DocxThemeColors> = {
  business: {
    primary: "1E3A5F",
    accent: "2563EB",
    accentSoft: "EFF6FF",
    text: "1F2937",
    muted: "6B7280",
    border: "D1D5DB",
    bgSubtle: "F9FAFB",
    link: "2563EB",
  },
  technical: {
    primary: "0F172A",
    accent: "0284C7",
    accentSoft: "E0F2FE",
    text: "1E293B",
    muted: "64748B",
    border: "CBD5E1",
    bgSubtle: "F8FAFC",
    link: "0284C7",
  },
  minimal: {
    primary: "18181B",
    accent: "52525B",
    accentSoft: "F4F4F5",
    text: "27272A",
    muted: "71717A",
    border: "E4E4E7",
    bgSubtle: "FAFAFA",
    link: "3F3F46",
  },
};

const CUSTOM_HL_PALETTE: Record<
  string,
  { fill: string; solidFill: string; text: string; border: string }
> = {
  critical: { fill: "FFF1F2", solidFill: "9F1239", text: "9F1239", border: "BE123C" },
  danger: { fill: "FFF1F2", solidFill: "9F1239", text: "9F1239", border: "BE123C" },
  high: { fill: "FFF7ED", solidFill: "C2410C", text: "C2410C", border: "EA580C" },
  medium: { fill: "FFFBEB", solidFill: "B45309", text: "B45309", border: "D97706" },
  warning: { fill: "FFFBEB", solidFill: "B45309", text: "B45309", border: "D97706" },
  low: { fill: "F0FDF4", solidFill: "15803D", text: "15803D", border: "16A34A" },
  success: { fill: "F0FDF4", solidFill: "15803D", text: "15803D", border: "16A34A" },
  info: { fill: "EFF6FF", solidFill: "1D4ED8", text: "1D4ED8", border: "2563EB" },
  scoping: { fill: "F5F3FF", solidFill: "6D28D9", text: "6D28D9", border: "7C3AED" },
  neutral: { fill: "F8FAFC", solidFill: "334155", text: "334155", border: "64748B" },
};

export function normalizeHexColor(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    return trimmed
      .split("")
      .map((ch) => ch + ch)
      .join("")
      .toUpperCase();
  }
  return null;
}

export function mixHexWithWhite(hex: string, colorRatio: number): string {
  const normalized = normalizeHexColor(hex) ?? "1E3A5F";
  const ratio = Math.max(0, Math.min(1, colorRatio));
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  const mix = (channel: number) =>
    Math.round(channel * ratio + 255 * (1 - ratio))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `${mix(r)}${mix(g)}${mix(b)}`;
}

export function resolveDocxPageLayout(
  pageSize: PageSize,
  orientation: PageOrientation
): DocxPageLayout {
  const base = PAGE_SIZE_TWIPS[pageSize] ?? PAGE_SIZE_TWIPS.A4;
  const isLandscape = orientation === "landscape";
  const top = Math.round(convertMillimetersToTwip(DOCX_MARGIN_TOP_MM));
  const right = Math.round(convertMillimetersToTwip(DOCX_MARGIN_RIGHT_MM));
  const bottom = Math.round(convertMillimetersToTwip(DOCX_MARGIN_BOTTOM_MM));
  const left = Math.round(convertMillimetersToTwip(DOCX_MARGIN_LEFT_MM));
  const header = Math.round(convertMillimetersToTwip(DOCX_HEADER_DISTANCE_MM));
  const footer = Math.round(convertMillimetersToTwip(DOCX_FOOTER_DISTANCE_MM));

  // docx automatically swaps width and height in <w:pgSz> when orientation is LANDSCAPE
  const effectivePageWidth = isLandscape ? base.height : base.width;
  const contentWidthTwips = Math.max(1440, effectivePageWidth - left - right);

  return {
    size: {
      width: base.width,
      height: base.height,
      orientation: isLandscape
        ? DocxPageOrientation.LANDSCAPE
        : DocxPageOrientation.PORTRAIT,
    },
    margin: {
      top,
      right,
      bottom,
      left,
      header,
      footer,
    },
    contentWidthTwips,
    contentWidthPx: Math.round(contentWidthTwips / 15),
  };
}

function resolveDocxFonts(
  theme: DocumentTheme,
  fontFamily: FontFamilyOption,
  lang: DocumentLang
): DocxThemeFonts {
  const sans = lang === "en" ? "Segoe UI" : "Yu Gothic";
  const serif = lang === "en" ? "Georgia" : "Yu Mincho";
  const mono = "Consolas";

  if (fontFamily === "sans") {
    return { body: sans, heading: sans, mono };
  }
  if (fontFamily === "serif") {
    return { body: serif, heading: serif, mono };
  }
  if (theme === "minimal") {
    return { body: serif, heading: sans, mono };
  }
  return { body: sans, heading: sans, mono };
}

export function resolveDocxTheme(
  frontmatter: DocumentFrontmatter,
  locale: Locale = "ja"
): ResolvedDocxTheme {
  const lang = resolveDocumentLang(frontmatter.lang, locale);
  const themeName: DocumentTheme = Object.prototype.hasOwnProperty.call(
    THEME_BASE_COLORS,
    frontmatter.theme
  )
    ? frontmatter.theme
    : "business";
  const base = THEME_BASE_COLORS[themeName];
  const primary = normalizeHexColor(frontmatter.primary_color) ?? base.primary;
  const accent = normalizeHexColor(frontmatter.accent_color) ?? base.accent;

  const colors: DocxThemeColors = {
    ...base,
    primary,
    accent,
    accentSoft: normalizeHexColor(frontmatter.accent_color)
      ? mixHexWithWhite(accent, 0.1)
      : base.accentSoft,
    link: accent,
  };

  const fontSizePt = Number.isFinite(frontmatter.font_size)
    ? Math.max(7, Math.min(20, frontmatter.font_size))
    : 10;
  const lineHeight = Number.isFinite(frontmatter.line_height)
    ? Math.max(1.1, Math.min(2.5, frontmatter.line_height))
    : 1.7;

  return {
    themeName,
    lang,
    colors,
    fonts: resolveDocxFonts(themeName, frontmatter.font_family, lang),
    bodySizeHalfPt: Math.round(fontSizePt * 2),
    lineSpacing: Math.round(fontSizePt * lineHeight * 20),
    lineRule: LineRuleType.AT_LEAST,
    headingHighlight: frontmatter.heading_highlight,
    pageLayout: resolveDocxPageLayout(
      frontmatter.page_size,
      frontmatter.orientation
    ),
  };
}

const HEADING_SIZE_RATIOS: Record<1 | 2 | 3 | 4 | 5 | 6, number> = {
  1: 1.65,
  2: 1.35,
  3: 1.15,
  4: 1.05,
  5: 1.0,
  6: 0.95,
};

const HEADING_SPACING_TWIPS: Record<
  1 | 2 | 3 | 4 | 5 | 6,
  { before: number; after: number }
> = {
  1: { before: 320, after: 140 },
  2: { before: 260, after: 120 },
  3: { before: 200, after: 100 },
  4: { before: 160, after: 80 },
  5: { before: 140, after: 60 },
  6: { before: 120, after: 60 },
};

/**
 * Resolves heading visual properties (font size, text color, shading, left/bottom borders)
 * aligned with `paged-css.ts` heading_highlight rules (h1-h3 default highlighted; h3 weaker than h2).
 */
export function resolveDocxHeadingStyle(
  level: 1 | 2 | 3 | 4 | 5 | 6,
  theme: ResolvedDocxTheme,
  customHighlight?: string | null
): DocxHeadingStyleSpec {
  const sizeHalfPt = Math.max(
    18,
    Math.round(theme.bodySizeHalfPt * HEADING_SIZE_RATIOS[level])
  );
  const spacing = HEADING_SPACING_TWIPS[level];
  const base: DocxHeadingStyleSpec = {
    sizeHalfPt,
    color: level <= 3 ? theme.colors.primary : theme.colors.text,
    spaceBeforeTwips: spacing.before,
    spaceAfterTwips: spacing.after,
  };

  const hlMode = theme.headingHighlight;
  const normalizedCustom = customHighlight?.trim().toLowerCase() ?? null;

  if (hlMode === "none" || normalizedCustom === "none") {
    if (level === 1) {
      base.bottomBorder = {
        style: BorderStyle.SINGLE,
        size: 6,
        color: theme.colors.border,
        space: 4,
      };
    }
    return base;
  }

  const customPalette =
    normalizedCustom === "primary"
      ? { fill: mixHexWithWhite(theme.colors.primary, 0.1), solidFill: theme.colors.primary, text: theme.colors.primary, border: theme.colors.primary }
      : normalizedCustom === "accent"
        ? { fill: mixHexWithWhite(theme.colors.accent, 0.1), solidFill: theme.colors.accent, text: theme.colors.primary, border: theme.colors.accent }
        : normalizedCustom ? CUSTOM_HL_PALETTE[normalizedCustom] : undefined;

  if (customPalette) {
    const palette = customPalette;
    if (hlMode === "solid" && level === 1) {
      return {
        ...base,
        color: "FFFFFF",
        shading: {
          type: ShadingType.CLEAR,
          color: "auto",
          fill: palette.solidFill,
        },
      };
    }
    return {
      ...base,
      color: palette.text,
      shading: {
        type: ShadingType.CLEAR,
        color: "auto",
        fill: palette.fill,
      },
      leftBorder: {
        style: BorderStyle.SINGLE,
        size: level === 1 ? 28 : level === 2 ? 24 : 18,
        color: palette.border,
        space: 8,
      },
    };
  }

  if (hlMode === "solid") {
    if (level === 1) {
      return {
        ...base,
        color: "FFFFFF",
        shading: {
          type: ShadingType.CLEAR,
          color: "auto",
          fill: theme.colors.primary,
        },
      };
    }
    if (level === 2) {
      return {
        ...base,
        color: theme.colors.primary,
        shading: {
          type: ShadingType.CLEAR,
          color: "auto",
          fill: mixHexWithWhite(theme.colors.primary, 0.1),
        },
        leftBorder: {
          style: BorderStyle.SINGLE,
          size: 28,
          color: theme.colors.primary,
          space: 8,
        },
      };
    }
    if (level === 3) {
      // h3 is intentionally weaker than h2 (no background fill, thinner accent border)
      return {
        ...base,
        color: theme.colors.primary,
        leftBorder: {
          style: BorderStyle.SINGLE,
          size: 20,
          color: theme.colors.accent,
          space: 8,
        },
      };
    }
    return base;
  }

  // Default: "tinted" — h1..h3 highlighted, with h3 visually lighter than h2
  if (level === 1) {
    return {
      ...base,
      color: theme.colors.primary,
      shading: {
        type: ShadingType.CLEAR,
        color: "auto",
        fill: mixHexWithWhite(theme.colors.primary, 0.1),
      },
      leftBorder: {
        style: BorderStyle.SINGLE,
        size: 32,
        color: theme.colors.primary,
        space: 8,
      },
    };
  }
  if (level === 2) {
    return {
      ...base,
      color: theme.colors.primary,
      shading: {
        type: ShadingType.CLEAR,
        color: "auto",
        fill: mixHexWithWhite(theme.colors.accent, 0.09),
      },
      leftBorder: {
        style: BorderStyle.SINGLE,
        size: 24,
        color: theme.colors.accent,
        space: 8,
      },
    };
  }
  if (level === 3) {
    return {
      ...base,
      color: theme.colors.primary,
      shading: {
        type: ShadingType.CLEAR,
        color: "auto",
        fill: mixHexWithWhite(theme.colors.accent, 0.04),
      },
      leftBorder: {
        style: BorderStyle.SINGLE,
        size: 16,
        color: mixHexWithWhite(theme.colors.accent, 0.65),
        space: 8,
      },
    };
  }

  return base;
}
