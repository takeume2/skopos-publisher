import type { DocumentFrontmatter, PageNumberStyle } from "@/types/document";
import type { DocumentZone, DocumentZoneKind } from "@/lib/document-zones";

export type PageKind = "cover" | "frontmatter" | "body" | "backcover";
export interface ComputedPageNumber { kind: PageKind; label: string | null; totalLabel: string | null; }
export type PageNumberingConfig = Pick<DocumentFrontmatter, "frontmatter_page_number" | "page_number_mode" | "body_page_start">;

export type ZonePageStartMode = "restart" | "continue";
export interface ZonePageNumberingRule { style: PageNumberStyle; startMode: ZonePageStartMode; start: number; prefix: string; }
export type ZonePageNumberingConfig = Record<DocumentZoneKind, ZonePageNumberingRule>;
export type ZonePageNumberingOverrides = Partial<Record<DocumentZoneKind, Partial<ZonePageNumberingRule>>>;
export type ZonePageKind = "cover" | DocumentZoneKind | "backcover";
export interface ComputedZonePageNumber { kind: ZonePageKind; pageNumber: number | null; label: string | null; }

export const DEFAULT_ZONE_PAGE_NUMBERING: Readonly<ZonePageNumberingConfig> = {
  front: { style: "lower-roman", startMode: "restart", start: 1, prefix: "" },
  main: { style: "decimal", startMode: "restart", start: 1, prefix: "" },
  back: { style: "decimal", startMode: "continue", start: 1, prefix: "" },
};

const VALID_PAGE_NUMBER_STYLES: ReadonlySet<PageNumberStyle> = new Set(["none", "decimal", "lower-roman", "upper-roman"]);
const ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
];

export function toRomanNumeral(num: number): string {
  if (!Number.isInteger(num) || num < 1 || num > 3999) return String(num);
  let remaining = num;
  let result = "";
  for (const [value, symbol] of ROMAN_NUMERALS) {
    while (remaining >= value) { result += symbol; remaining -= value; }
  }
  return result;
}

export function formatPageNumber(value: number, style: PageNumberStyle, prefix = ""): string | null {
  if (style === "none" || !Number.isInteger(value) || value < 1) return null;
  const safePrefix = typeof prefix === "string" ? prefix : "";
  const formatted = style === "lower-roman" ? toRomanNumeral(value).toLowerCase() : style === "upper-roman" ? toRomanNumeral(value) : String(value);
  return `${safePrefix}${formatted}`;
}

export function hasExplicitDocumentZones(zones: readonly DocumentZone[] | undefined): boolean {
  if (!zones || zones.length === 0) return false;
  return zones.length > 1 || zones[0].zone !== "main" || zones[0].directiveLine !== null;
}

export function normalizeZonePageNumberingRule(
  rule: Partial<ZonePageNumberingRule> | undefined,
  fallback: ZonePageNumberingRule
): ZonePageNumberingRule {
  const style = rule?.style && VALID_PAGE_NUMBER_STYLES.has(rule.style) ? rule.style : fallback.style;
  const startMode: ZonePageStartMode = rule?.startMode === "restart" || rule?.startMode === "continue" ? rule.startMode : fallback.startMode;
  const rawStart = rule?.start ?? fallback.start;
  const start = Number.isFinite(rawStart) ? Math.max(1, Math.min(9999, Math.trunc(rawStart))) : fallback.start;
  const prefix = typeof rule?.prefix === "string" ? rule.prefix : fallback.prefix;
  return { style, startMode, start, prefix };
}

export function resolveZonePageNumberingConfig(overrides?: ZonePageNumberingOverrides): ZonePageNumberingConfig {
  return {
    front: normalizeZonePageNumberingRule(overrides?.front, DEFAULT_ZONE_PAGE_NUMBERING.front),
    main: normalizeZonePageNumberingRule(overrides?.main, DEFAULT_ZONE_PAGE_NUMBERING.main),
    back: normalizeZonePageNumberingRule(overrides?.back, DEFAULT_ZONE_PAGE_NUMBERING.back),
  };
}

export function computeZonePageNumbers(
  pageKinds: readonly ZonePageKind[],
  overrides?: ZonePageNumberingOverrides
): ComputedZonePageNumber[] {
  const rules = resolveZonePageNumberingConfig(overrides);
  let activeZone: DocumentZoneKind | null = null;
  let currentCounter = 0;

  return pageKinds.map((kind) => {
    if (kind === "cover" || kind === "backcover") return { kind, pageNumber: null, label: null };
    const rule = rules[kind];
    if (kind !== activeZone) {
      currentCounter = rule.startMode === "restart" || currentCounter === 0 ? rule.start : currentCounter + 1;
      activeZone = kind;
    } else {
      currentCounter += 1;
    }
    const label = formatPageNumber(currentCounter, rule.style, rule.prefix);
    return { kind, pageNumber: label === null ? null : currentCounter, label };
  });
}

export function computePageNumbers(pageKinds: readonly PageKind[], config: PageNumberingConfig): ComputedPageNumber[] {
  const { frontmatter_page_number: fmStyle, page_number_mode: mode } = config;
  const start = Number.isFinite(config.body_page_start) ? Math.max(1, Math.min(9999, Math.trunc(config.body_page_start))) : 1;
  const fmCount = pageKinds.filter((k) => k === "frontmatter").length;
  const bodyCount = pageKinds.filter((k) => k === "body").length;
  const total = start - 1 + (mode === "continuous" ? fmCount + bodyCount : bodyCount);
  let fmIdx = 0, bodyOffset = 0, seqOffset = 0;

  return pageKinds.map((kind) => {
    if (kind === "cover" || kind === "backcover") return { kind, label: null, totalLabel: null };
    if (mode === "continuous") {
      const n = start + seqOffset++;
      const style: PageNumberStyle = kind === "frontmatter" ? fmStyle : "decimal";
      return { kind, label: formatPageNumber(n, style), totalLabel: formatPageNumber(total, style) };
    }
    if (kind === "frontmatter") {
      return { kind, label: formatPageNumber(++fmIdx, fmStyle), totalLabel: formatPageNumber(fmCount, fmStyle) };
    }
    return { kind, label: String(start + bodyOffset++), totalLabel: String(total) };
  });
}
