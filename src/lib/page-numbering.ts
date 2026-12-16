import type { DocumentFrontmatter, PageNumberMode, PageNumberStyle } from "@/types/document";
import type { DocumentZone, DocumentZoneKind } from "@/lib/document-zones";

export type PageKind = "cover" | "frontmatter" | "body" | "backcover";
export interface ComputedPageNumber { kind: PageKind; label: string | null; totalLabel: string | null; }
export type PageNumberingConfig = Partial<
  Pick<DocumentFrontmatter, "frontmatter_page_number" | "page_number_mode" | "body_page_start">
> &
  Pick<DocumentFrontmatter, "zone_page_numbering">;
export type LegacyPageNumberingInput = Partial<
  Pick<DocumentFrontmatter, "frontmatter_page_number" | "page_number_mode" | "body_page_start">
>;

export type ZonePageStartMode = "restart" | "continue";
export interface ZonePageNumberingRule { style: PageNumberStyle; startMode: ZonePageStartMode; start: number; prefix: string; }
export type ZonePageNumberingConfig = Record<DocumentZoneKind, ZonePageNumberingRule>;
export type ZonePageNumberingOverrides = Partial<Record<DocumentZoneKind, Partial<ZonePageNumberingRule>>>;
export type ZonePageKind = "cover" | DocumentZoneKind | "backcover";
export type UnifiedPageKind = ZonePageKind | PageKind;
export interface UnifiedComputedPageNumber<K extends UnifiedPageKind = UnifiedPageKind> {
  kind: K;
  pageNumber: number | null;
  label: string | null;
  totalLabel: string | null;
}
export type ComputedZonePageNumber = UnifiedComputedPageNumber<ZonePageKind>;

export const DOCUMENT_ZONE_KINDS: readonly DocumentZoneKind[] = ["front", "main", "back"];
export const MAX_ZONE_PAGE_PREFIX_LENGTH = 20;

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

export function sanitizeZonePagePrefix(value: unknown, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  return value.replace(/[\r\n\t\x00-\x1f\x7f]/g, "").slice(0, MAX_ZONE_PAGE_PREFIX_LENGTH);
}

export function normalizeZonePageNumberingRule(
  rule: Partial<ZonePageNumberingRule> | undefined,
  fallback: ZonePageNumberingRule
): ZonePageNumberingRule {
  const style = rule?.style && VALID_PAGE_NUMBER_STYLES.has(rule.style) ? rule.style : fallback.style;
  const startMode: ZonePageStartMode = rule?.startMode === "restart" || rule?.startMode === "continue" ? rule.startMode : fallback.startMode;
  const rawStart = rule?.start ?? fallback.start;
  const start = Number.isFinite(rawStart) ? Math.max(1, Math.min(9999, Math.trunc(rawStart))) : fallback.start;
  const prefix = typeof rule?.prefix === "string" ? sanitizeZonePagePrefix(rule.prefix, fallback.prefix) : fallback.prefix;
  return { style, startMode, start, prefix };
}

export function resolveZonePageNumberingConfig(overrides?: ZonePageNumberingOverrides): ZonePageNumberingConfig {
  return {
    front: normalizeZonePageNumberingRule(overrides?.front, DEFAULT_ZONE_PAGE_NUMBERING.front),
    main: normalizeZonePageNumberingRule(overrides?.main, DEFAULT_ZONE_PAGE_NUMBERING.main),
    back: normalizeZonePageNumberingRule(overrides?.back, DEFAULT_ZONE_PAGE_NUMBERING.back),
  };
}

export function compactZonePageNumberingOverrides(config: ZonePageNumberingConfig): ZonePageNumberingOverrides | undefined {
  const out: ZonePageNumberingOverrides = {};
  for (const zone of DOCUMENT_ZONE_KINDS) {
    const rule = config[zone];
    const def = DEFAULT_ZONE_PAGE_NUMBERING[zone];
    const diff: Partial<ZonePageNumberingRule> = {};
    if (rule.style !== def.style) diff.style = rule.style;
    if (rule.startMode !== def.startMode) diff.startMode = rule.startMode;
    if (rule.start !== def.start) diff.start = rule.start;
    if (rule.prefix !== def.prefix) diff.prefix = rule.prefix;
    if (Object.keys(diff).length > 0) out[zone] = diff;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function updateZonePageNumberingOverrides(
  current: ZonePageNumberingOverrides | undefined,
  zone: DocumentZoneKind,
  patch: Partial<ZonePageNumberingRule>
): ZonePageNumberingOverrides | undefined {
  const resolved = resolveZonePageNumberingConfig(current);
  const nextRule = normalizeZonePageNumberingRule({ ...resolved[zone], ...patch }, DEFAULT_ZONE_PAGE_NUMBERING[zone]);
  return compactZonePageNumberingOverrides({ ...resolved, [zone]: nextRule });
}

export function areZonePageNumberingOverridesEqual(
  a: ZonePageNumberingOverrides | undefined,
  b: ZonePageNumberingOverrides | undefined
): boolean {
  if (a === b) return true;
  const ra = resolveZonePageNumberingConfig(a);
  const rb = resolveZonePageNumberingConfig(b);
  return DOCUMENT_ZONE_KINDS.every((z) =>
    ra[z].style === rb[z].style && ra[z].startMode === rb[z].startMode && ra[z].start === rb[z].start && ra[z].prefix === rb[z].prefix
  );
}

function toDocumentZoneKind(kind: UnifiedPageKind): DocumentZoneKind | null {
  if (kind === "front" || kind === "frontmatter") return "front";
  if (kind === "main" || kind === "body") return "main";
  if (kind === "back") return "back";
  return null;
}

export function computeUnifiedPageNumbers<K extends UnifiedPageKind>(
  pageKinds: readonly K[],
  config: PageNumberingConfig = {}
): UnifiedComputedPageNumber<K>[] {
  if (pageKinds.length === 0) return [];

  const rules = resolvePageNumberingConfig(config ?? {});
  const segmentTotals: number[] = [];
  const entries: Array<{
    kind: K;
    rule: ZonePageNumberingRule | null;
    counter: number | null;
    segmentIndex: number;
  }> = [];

  let activeZone: DocumentZoneKind | null = null;
  let currentCounter = 0;
  let segmentIndex = -1;

  for (const kind of pageKinds) {
    const zone = toDocumentZoneKind(kind);
    if (zone === null) {
      entries.push({ kind, rule: null, counter: null, segmentIndex: -1 });
      continue;
    }

    const rule = rules[zone];
    if (zone !== activeZone) {
      if (segmentIndex === -1 || rule.startMode === "restart") {
        currentCounter = rule.start;
        segmentIndex = segmentTotals.length;
        segmentTotals.push(currentCounter);
      } else {
        currentCounter += 1;
        segmentTotals[segmentIndex] = currentCounter;
      }
      activeZone = zone;
    } else {
      currentCounter += 1;
      segmentTotals[segmentIndex] = currentCounter;
    }

    entries.push({ kind, rule, counter: currentCounter, segmentIndex });
  }

  return entries.map(({ kind, rule, counter, segmentIndex: segIdx }) => {
    if (rule === null || counter === null) {
      return { kind, pageNumber: null, label: null, totalLabel: null };
    }
    const label = formatPageNumber(counter, rule.style, rule.prefix);
    if (label === null) {
      return { kind, pageNumber: null, label: null, totalLabel: null };
    }
    const totalLabel = formatPageNumber(segmentTotals[segIdx], rule.style, rule.prefix);
    return { kind, pageNumber: counter, label, totalLabel };
  });
}

export function computeZonePageNumbers(
  pageKinds: readonly ZonePageKind[],
  overrides?: ZonePageNumberingOverrides
): ComputedZonePageNumber[] {
  return computeUnifiedPageNumbers(pageKinds, { zone_page_numbering: overrides });
}

export function hasLegacyPageNumberingFields(config: LegacyPageNumberingInput): boolean {
  return (
    config.frontmatter_page_number !== undefined ||
    config.page_number_mode !== undefined ||
    config.body_page_start !== undefined
  );
}

export function migrateLegacyPageNumbering(legacy: LegacyPageNumberingInput): ZonePageNumberingOverrides | undefined {
  const fmStyle: PageNumberStyle =
    legacy.frontmatter_page_number && VALID_PAGE_NUMBER_STYLES.has(legacy.frontmatter_page_number)
      ? legacy.frontmatter_page_number
      : "none";
  const mode: PageNumberMode = legacy.page_number_mode === "continuous" ? "continuous" : "body-reset";
  const start = Number.isFinite(legacy.body_page_start)
    ? Math.max(1, Math.min(9999, Math.trunc(legacy.body_page_start!)))
    : 1;

  return compactZonePageNumberingOverrides({
    front: {
      ...DEFAULT_ZONE_PAGE_NUMBERING.front,
      style: fmStyle,
      start: mode === "continuous" ? start : DEFAULT_ZONE_PAGE_NUMBERING.front.start,
    },
    main: {
      ...DEFAULT_ZONE_PAGE_NUMBERING.main,
      startMode: mode === "continuous" ? "continue" : "restart",
      start,
    },
    back: { ...DEFAULT_ZONE_PAGE_NUMBERING.back },
  });
}

export function resolvePageNumberingConfig(config: PageNumberingConfig): ZonePageNumberingConfig {
  if (config.zone_page_numbering !== undefined) {
    return resolveZonePageNumberingConfig(config.zone_page_numbering);
  }
  if (hasLegacyPageNumberingFields(config)) {
    return resolveZonePageNumberingConfig(migrateLegacyPageNumbering(config));
  }
  return resolveZonePageNumberingConfig(undefined);
}

export function computePageNumbers(pageKinds: readonly PageKind[], config: PageNumberingConfig): ComputedPageNumber[] {
  return computeUnifiedPageNumbers(pageKinds, config).map(({ kind, label, totalLabel }) => ({
    kind,
    label,
    totalLabel,
  }));
}
