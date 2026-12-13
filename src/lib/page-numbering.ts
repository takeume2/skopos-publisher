import type { DocumentFrontmatter, PageNumberStyle } from "@/types/document";

export type PageKind = "cover" | "frontmatter" | "body" | "backcover";
export interface ComputedPageNumber { kind: PageKind; label: string | null; totalLabel: string | null; }
export type PageNumberingConfig = Pick<DocumentFrontmatter, "frontmatter_page_number" | "page_number_mode" | "body_page_start">;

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

export function formatPageNumber(value: number, style: PageNumberStyle): string | null {
  if (style === "none" || !Number.isInteger(value) || value < 1) return null;
  if (style === "lower-roman") return toRomanNumeral(value).toLowerCase();
  if (style === "upper-roman") return toRomanNumeral(value);
  return String(value);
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
