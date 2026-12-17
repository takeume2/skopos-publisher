import { describe, it, expect } from "vitest";
import {
  areZonePageNumberingOverridesEqual,
  compactZonePageNumberingOverrides,
  computePageNumbers,
  computeUnifiedPageNumbers,
  computeZonePageNumbers,
  DEFAULT_ZONE_PAGE_NUMBERING,
  formatPageNumber,
  hasExplicitDocumentZones,
  hasLegacyPageNumberingFields,
  MAX_ZONE_PAGE_PREFIX_LENGTH,
  migrateLegacyPageNumbering,
  normalizeZonePageNumberingRule,
  resolvePageNumberingConfig,
  resolveZonePageNumberingConfig,
  sanitizeZonePagePrefix,
  toRomanNumeral,
  updateZonePageNumberingOverrides,
  type ComputedPageNumber,
  type ComputedZonePageNumber,
  type PageKind,
  type PageNumberingConfig,
  type UnifiedPageKind,
  type ZonePageKind,
  type ZonePageNumberingOverrides,
  type ZonePageNumberingRule,
  type ZonePageStartMode,
} from "@/lib/page-numbering";
import type { DocumentZone } from "@/lib/document-zones";
import type { PageNumberStyle } from "@/types/document";

describe("toRomanNumeral", () => {
  it("converts standard integers including subtractive notation", () => {
    expect(toRomanNumeral(1)).toBe("I");
    expect(toRomanNumeral(2)).toBe("II");
    expect(toRomanNumeral(3)).toBe("III");
    expect(toRomanNumeral(4)).toBe("IV");
    expect(toRomanNumeral(5)).toBe("V");
    expect(toRomanNumeral(9)).toBe("IX");
    expect(toRomanNumeral(10)).toBe("X");
    expect(toRomanNumeral(14)).toBe("XIV");
    expect(toRomanNumeral(40)).toBe("XL");
    expect(toRomanNumeral(42)).toBe("XLII");
    expect(toRomanNumeral(50)).toBe("L");
    expect(toRomanNumeral(90)).toBe("XC");
    expect(toRomanNumeral(100)).toBe("C");
    expect(toRomanNumeral(400)).toBe("CD");
    expect(toRomanNumeral(500)).toBe("D");
    expect(toRomanNumeral(900)).toBe("CM");
    expect(toRomanNumeral(1000)).toBe("M");
    expect(toRomanNumeral(1994)).toBe("MCMXCIV");
    expect(toRomanNumeral(2026)).toBe("MMXXVI");
  });

  it("handles lower and upper boundaries (1, 3999, 0, 4000)", () => {
    expect(toRomanNumeral(1)).toBe("I");
    expect(toRomanNumeral(3999)).toBe("MMMCMXCIX");
    expect(toRomanNumeral(0)).toBe("0");
    expect(toRomanNumeral(4000)).toBe("4000");
  });

  it("falls back to String(num) for negative, fractional, and non-finite inputs", () => {
    expect(toRomanNumeral(-1)).toBe("-1");
    expect(toRomanNumeral(-100)).toBe("-100");
    expect(toRomanNumeral(0.5)).toBe("0.5");
    expect(toRomanNumeral(1.5)).toBe("1.5");
    expect(toRomanNumeral(Number.NaN)).toBe("NaN");
    expect(toRomanNumeral(Number.POSITIVE_INFINITY)).toBe("Infinity");
    expect(toRomanNumeral(Number.NEGATIVE_INFINITY)).toBe("-Infinity");
    expect(toRomanNumeral(Number.MAX_SAFE_INTEGER)).toBe(
      String(Number.MAX_SAFE_INTEGER)
    );
  });
});

describe("formatPageNumber", () => {
  it("formats positive integers according to each PageNumberStyle", () => {
    expect(formatPageNumber(1, "decimal")).toBe("1");
    expect(formatPageNumber(42, "decimal")).toBe("42");

    expect(formatPageNumber(1, "lower-roman")).toBe("i");
    expect(formatPageNumber(4, "lower-roman")).toBe("iv");
    expect(formatPageNumber(9, "lower-roman")).toBe("ix");
    expect(formatPageNumber(14, "lower-roman")).toBe("xiv");

    expect(formatPageNumber(1, "upper-roman")).toBe("I");
    expect(formatPageNumber(4, "upper-roman")).toBe("IV");
    expect(formatPageNumber(9, "upper-roman")).toBe("IX");
    expect(formatPageNumber(14, "upper-roman")).toBe("XIV");

    expect(formatPageNumber(1, "none")).toBeNull();
    expect(formatPageNumber(10, "none")).toBeNull();
  });

  it("handles Roman numeral upper boundary (3999) and fallback (4000)", () => {
    expect(formatPageNumber(3999, "lower-roman")).toBe("mmmcmxcix");
    expect(formatPageNumber(3999, "upper-roman")).toBe("MMMCMXCIX");
    expect(formatPageNumber(4000, "lower-roman")).toBe("4000");
    expect(formatPageNumber(4000, "upper-roman")).toBe("4000");
    expect(formatPageNumber(4000, "decimal")).toBe("4000");
  });

  it("returns null for 0, negative, fractional, and non-finite values across all styles", () => {
    const styles: readonly PageNumberStyle[] = [
      "none",
      "decimal",
      "lower-roman",
      "upper-roman",
    ];
    const invalidValues = [
      0,
      -1,
      -10,
      0.5,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];

    for (const style of styles) {
      for (const value of invalidValues) {
        expect(formatPageNumber(value, style)).toBeNull();
      }
    }
  });
});

describe("computePageNumbers", () => {
  const fullDocPages: readonly PageKind[] = [
    "cover",
    "frontmatter",
    "frontmatter",
    "body",
    "body",
    "body",
    "backcover",
  ];

  describe("body-reset mode", () => {
    it("hides cover, backcover, and frontmatter numbers when frontmatter_page_number is none", () => {
      const config: PageNumberingConfig = {
        frontmatter_page_number: "none",
        page_number_mode: "body-reset",
        body_page_start: 1,
      };

      const expected: ComputedPageNumber[] = [
        { kind: "cover", label: null, totalLabel: null },
        { kind: "frontmatter", label: null, totalLabel: null },
        { kind: "frontmatter", label: null, totalLabel: null },
        { kind: "body", label: "1", totalLabel: "3" },
        { kind: "body", label: "2", totalLabel: "3" },
        { kind: "body", label: "3", totalLabel: "3" },
        { kind: "backcover", label: null, totalLabel: null },
      ];

      expect(computePageNumbers(fullDocPages, config)).toEqual(expected);
    });

    it("numbers frontmatter independently in lower-roman, upper-roman, and decimal", () => {
      const lowerRoman = computePageNumbers(fullDocPages, {
        frontmatter_page_number: "lower-roman",
        page_number_mode: "body-reset",
        body_page_start: 1,
      });
      expect(lowerRoman).toEqual([
        { kind: "cover", label: null, totalLabel: null },
        { kind: "frontmatter", label: "i", totalLabel: "ii" },
        { kind: "frontmatter", label: "ii", totalLabel: "ii" },
        { kind: "body", label: "1", totalLabel: "3" },
        { kind: "body", label: "2", totalLabel: "3" },
        { kind: "body", label: "3", totalLabel: "3" },
        { kind: "backcover", label: null, totalLabel: null },
      ]);

      const upperRoman = computePageNumbers(fullDocPages, {
        frontmatter_page_number: "upper-roman",
        page_number_mode: "body-reset",
        body_page_start: 1,
      });
      expect(upperRoman[1]).toEqual({
        kind: "frontmatter",
        label: "I",
        totalLabel: "II",
      });
      expect(upperRoman[2]).toEqual({
        kind: "frontmatter",
        label: "II",
        totalLabel: "II",
      });
      expect(upperRoman[3]).toEqual({
        kind: "body",
        label: "1",
        totalLabel: "3",
      });

      const decimal = computePageNumbers(fullDocPages, {
        frontmatter_page_number: "decimal",
        page_number_mode: "body-reset",
        body_page_start: 1,
      });
      expect(decimal[1]).toEqual({
        kind: "frontmatter",
        label: "1",
        totalLabel: "2",
      });
      expect(decimal[2]).toEqual({
        kind: "frontmatter",
        label: "2",
        totalLabel: "2",
      });
      expect(decimal[3]).toEqual({
        kind: "body",
        label: "1",
        totalLabel: "3",
      });
    });

    it("applies body_page_start only to body pages and updates body total accordingly", () => {
      const result = computePageNumbers(fullDocPages, {
        frontmatter_page_number: "lower-roman",
        page_number_mode: "body-reset",
        body_page_start: 5,
      });

      expect(result).toEqual([
        { kind: "cover", label: null, totalLabel: null },
        { kind: "frontmatter", label: "i", totalLabel: "ii" },
        { kind: "frontmatter", label: "ii", totalLabel: "ii" },
        { kind: "body", label: "5", totalLabel: "7" },
        { kind: "body", label: "6", totalLabel: "7" },
        { kind: "body", label: "7", totalLabel: "7" },
        { kind: "backcover", label: null, totalLabel: null },
      ]);
    });
  });

  describe("continuous mode", () => {
    it("numbers frontmatter and body continuously in decimal", () => {
      const result = computePageNumbers(fullDocPages, {
        frontmatter_page_number: "decimal",
        page_number_mode: "continuous",
        body_page_start: 1,
      });

      expect(result).toEqual([
        { kind: "cover", label: null, totalLabel: null },
        { kind: "frontmatter", label: "1", totalLabel: "5" },
        { kind: "frontmatter", label: "2", totalLabel: "5" },
        { kind: "body", label: "3", totalLabel: "5" },
        { kind: "body", label: "4", totalLabel: "5" },
        { kind: "body", label: "5", totalLabel: "5" },
        { kind: "backcover", label: null, totalLabel: null },
      ]);
    });

    it("formats frontmatter with frontmatter_page_number while keeping continuous count across body", () => {
      const lowerRoman = computePageNumbers(fullDocPages, {
        frontmatter_page_number: "lower-roman",
        page_number_mode: "continuous",
        body_page_start: 1,
      });
      expect(lowerRoman).toEqual([
        { kind: "cover", label: null, totalLabel: null },
        { kind: "frontmatter", label: "i", totalLabel: "v" },
        { kind: "frontmatter", label: "ii", totalLabel: "v" },
        { kind: "body", label: "3", totalLabel: "5" },
        { kind: "body", label: "4", totalLabel: "5" },
        { kind: "body", label: "5", totalLabel: "5" },
        { kind: "backcover", label: null, totalLabel: null },
      ]);

      const upperRoman = computePageNumbers(fullDocPages, {
        frontmatter_page_number: "upper-roman",
        page_number_mode: "continuous",
        body_page_start: 1,
      });
      expect(upperRoman[1]).toEqual({
        kind: "frontmatter",
        label: "I",
        totalLabel: "V",
      });
      expect(upperRoman[2]).toEqual({
        kind: "frontmatter",
        label: "II",
        totalLabel: "V",
      });
      expect(upperRoman[3]).toEqual({
        kind: "body",
        label: "3",
        totalLabel: "5",
      });
    });

    it("suppresses frontmatter labels when frontmatter_page_number is none but still advances sequence", () => {
      const result = computePageNumbers(fullDocPages, {
        frontmatter_page_number: "none",
        page_number_mode: "continuous",
        body_page_start: 1,
      });

      expect(result).toEqual([
        { kind: "cover", label: null, totalLabel: null },
        { kind: "frontmatter", label: null, totalLabel: null },
        { kind: "frontmatter", label: null, totalLabel: null },
        { kind: "body", label: "3", totalLabel: "5" },
        { kind: "body", label: "4", totalLabel: "5" },
        { kind: "body", label: "5", totalLabel: "5" },
        { kind: "backcover", label: null, totalLabel: null },
      ]);
    });

    it("starts the continuous sequence from body_page_start", () => {
      const result = computePageNumbers(
        ["frontmatter", "body", "body"],
        {
          frontmatter_page_number: "upper-roman",
          page_number_mode: "continuous",
          body_page_start: 10,
        }
      );

      expect(result).toEqual([
        { kind: "frontmatter", label: "X", totalLabel: "XII" },
        { kind: "body", label: "11", totalLabel: "12" },
        { kind: "body", label: "12", totalLabel: "12" },
      ]);
    });
  });

  describe("boundary and edge cases", () => {
    it("returns an empty array for empty pageKinds", () => {
      const config: PageNumberingConfig = {
        frontmatter_page_number: "lower-roman",
        page_number_mode: "body-reset",
        body_page_start: 1,
      };
      expect(computePageNumbers([], config)).toEqual([]);
    });

    it("returns null labels for cover-only and backcover-only documents", () => {
      const config: PageNumberingConfig = {
        frontmatter_page_number: "decimal",
        page_number_mode: "continuous",
        body_page_start: 1,
      };
      expect(computePageNumbers(["cover"], config)).toEqual([
        { kind: "cover", label: null, totalLabel: null },
      ]);
      expect(computePageNumbers(["backcover"], config)).toEqual([
        { kind: "backcover", label: null, totalLabel: null },
      ]);
      expect(computePageNumbers(["cover", "backcover"], config)).toEqual([
        { kind: "cover", label: null, totalLabel: null },
        { kind: "backcover", label: null, totalLabel: null },
      ]);
    });

    it("handles body-only and frontmatter-only page sequences", () => {
      expect(
        computePageNumbers(["body"], {
          frontmatter_page_number: "none",
          page_number_mode: "body-reset",
          body_page_start: 1,
        })
      ).toEqual([{ kind: "body", label: "1", totalLabel: "1" }]);

      expect(
        computePageNumbers(["frontmatter", "frontmatter"], {
          frontmatter_page_number: "lower-roman",
          page_number_mode: "body-reset",
          body_page_start: 1,
        })
      ).toEqual([
        { kind: "frontmatter", label: "i", totalLabel: "ii" },
        { kind: "frontmatter", label: "ii", totalLabel: "ii" },
      ]);

      expect(
        computePageNumbers(["frontmatter", "frontmatter"], {
          frontmatter_page_number: "lower-roman",
          page_number_mode: "continuous",
          body_page_start: 1,
        })
      ).toEqual([
        { kind: "frontmatter", label: "i", totalLabel: "ii" },
        { kind: "frontmatter", label: "ii", totalLabel: "ii" },
      ]);
    });

    it("clamps body_page_start to [1, 9999] and truncates fractional values", () => {
      const basePages: readonly PageKind[] = ["body", "body"];

      expect(
        computePageNumbers(basePages, {
          frontmatter_page_number: "none",
          page_number_mode: "body-reset",
          body_page_start: 0,
        })
      ).toEqual([
        { kind: "body", label: "1", totalLabel: "2" },
        { kind: "body", label: "2", totalLabel: "2" },
      ]);

      expect(
        computePageNumbers(basePages, {
          frontmatter_page_number: "none",
          page_number_mode: "body-reset",
          body_page_start: -10,
        })
      ).toEqual([
        { kind: "body", label: "1", totalLabel: "2" },
        { kind: "body", label: "2", totalLabel: "2" },
      ]);

      expect(
        computePageNumbers(basePages, {
          frontmatter_page_number: "none",
          page_number_mode: "body-reset",
          body_page_start: 3.9,
        })
      ).toEqual([
        { kind: "body", label: "3", totalLabel: "4" },
        { kind: "body", label: "4", totalLabel: "4" },
      ]);

      expect(
        computePageNumbers(basePages, {
          frontmatter_page_number: "none",
          page_number_mode: "body-reset",
          body_page_start: 9999,
        })
      ).toEqual([
        { kind: "body", label: "9999", totalLabel: "10000" },
        { kind: "body", label: "10000", totalLabel: "10000" },
      ]);

      expect(
        computePageNumbers(basePages, {
          frontmatter_page_number: "none",
          page_number_mode: "body-reset",
          body_page_start: 12345,
        })
      ).toEqual([
        { kind: "body", label: "9999", totalLabel: "10000" },
        { kind: "body", label: "10000", totalLabel: "10000" },
      ]);
    });

    it("falls back to body_page_start = 1 for NaN, Infinity, -Infinity, and runtime undefined", () => {
      const basePages: readonly PageKind[] = ["body", "body"];
      const invalidStarts: number[] = [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        undefined as unknown as number,
      ];

      for (const body_page_start of invalidStarts) {
        expect(
          computePageNumbers(basePages, {
            frontmatter_page_number: "none",
            page_number_mode: "body-reset",
            body_page_start,
          })
        ).toEqual([
          { kind: "body", label: "1", totalLabel: "2" },
          { kind: "body", label: "2", totalLabel: "2" },
        ]);
      }
    });

    it("falls back from Roman numerals to decimal strings past 3999 in continuous mode", () => {
      const result = computePageNumbers(
        ["frontmatter", "frontmatter", "body"],
        {
          frontmatter_page_number: "lower-roman",
          page_number_mode: "continuous",
          body_page_start: 3999,
        }
      );

      expect(result).toEqual([
        { kind: "frontmatter", label: "mmmcmxcix", totalLabel: "4001" },
        { kind: "frontmatter", label: "4000", totalLabel: "4001" },
        { kind: "body", label: "4001", totalLabel: "4001" },
      ]);
    });

    it("does not advance counters on interspersed cover/backcover pages and does not mutate input", () => {
      const pages: PageKind[] = [
        "cover",
        "frontmatter",
        "cover",
        "body",
        "backcover",
        "body",
        "backcover",
      ];
      const snapshot = [...pages];

      const result = computePageNumbers(pages, {
        frontmatter_page_number: "lower-roman",
        page_number_mode: "body-reset",
        body_page_start: 1,
      });

      expect(pages).toEqual(snapshot);
      expect(result).toEqual([
        { kind: "cover", label: null, totalLabel: null },
        { kind: "frontmatter", label: "i", totalLabel: "i" },
        { kind: "cover", label: null, totalLabel: null },
        { kind: "body", label: "1", totalLabel: "2" },
        { kind: "backcover", label: null, totalLabel: null },
        { kind: "body", label: "2", totalLabel: "2" },
        { kind: "backcover", label: null, totalLabel: null },
      ]);
    });
  });
});

describe("formatPageNumber with prefix (#160)", () => {
  it("prepends prefix for decimal, lower-roman, and upper-roman styles", () => {
    expect(formatPageNumber(1, "decimal", "A-")).toBe("A-1");
    expect(formatPageNumber(12, "decimal", "付録-")).toBe("付録-12");
    expect(formatPageNumber(1, "lower-roman", "p.")).toBe("p.i");
    expect(formatPageNumber(4, "lower-roman", "f-")).toBe("f-iv");
    expect(formatPageNumber(9, "upper-roman", "P-")).toBe("P-IX");
  });

  it("handles empty, undefined, and non-string prefixes safely", () => {
    expect(formatPageNumber(1, "decimal", "")).toBe("1");
    expect(formatPageNumber(3, "lower-roman", "")).toBe("iii");
    expect(formatPageNumber(2, "decimal", undefined)).toBe("2");
    expect(formatPageNumber(2, "decimal", null as unknown as string)).toBe("2");
    expect(formatPageNumber(2, "decimal", 123 as unknown as string)).toBe("2");
  });

  it("returns null for none style and invalid boundary numbers even when prefix is specified", () => {
    expect(formatPageNumber(1, "none", "A-")).toBeNull();
    expect(formatPageNumber(0, "decimal", "A-")).toBeNull();
    expect(formatPageNumber(0, "lower-roman", "f-")).toBeNull();
    expect(formatPageNumber(-5, "decimal", "A-")).toBeNull();
    expect(formatPageNumber(1.5, "decimal", "A-")).toBeNull();
    expect(formatPageNumber(Number.NaN, "decimal", "A-")).toBeNull();
    expect(formatPageNumber(Number.POSITIVE_INFINITY, "decimal", "A-")).toBeNull();
  });

  it("handles large numbers including Roman numeral boundary 3999 and fallback 4000+", () => {
    expect(formatPageNumber(3999, "lower-roman", "f-")).toBe("f-mmmcmxcix");
    expect(formatPageNumber(4000, "lower-roman", "f-")).toBe("f-4000");
    expect(formatPageNumber(99999, "decimal", "A-")).toBe("A-99999");
    expect(formatPageNumber(Number.MAX_SAFE_INTEGER, "decimal", "P-")).toBe(
      `P-${Number.MAX_SAFE_INTEGER}`
    );
  });
});

describe("hasExplicitDocumentZones (#160)", () => {
  it("returns false for undefined, empty array, or single implicit main zone", () => {
    expect(hasExplicitDocumentZones(undefined)).toBe(false);
    expect(hasExplicitDocumentZones([])).toBe(false);
    const implicitMain: DocumentZone[] = [
      { zone: "main", startLine: 1, endLine: 3, directiveLine: null, content: "# Hello" },
    ];
    expect(hasExplicitDocumentZones(implicitMain)).toBe(false);
  });

  it("returns true when directives or non-main/multiple zones are present", () => {
    expect(
      hasExplicitDocumentZones([
        { zone: "main", startLine: 2, endLine: 3, directiveLine: 1, content: "# Body" },
      ])
    ).toBe(true);
    expect(
      hasExplicitDocumentZones([
        { zone: "front", startLine: 2, endLine: 2, directiveLine: 1, content: "Preface" },
      ])
    ).toBe(true);
    expect(
      hasExplicitDocumentZones([
        { zone: "main", startLine: 1, endLine: 1, directiveLine: null, content: "Body" },
        { zone: "back", startLine: 3, endLine: 3, directiveLine: 2, content: "Appendix" },
      ])
    ).toBe(true);
  });
});

describe("zone page numbering config and computation (#160)", () => {
  it("normalizes invalid styles, startModes, out-of-range starts, and non-string prefixes", () => {
    const fallback: ZonePageNumberingRule = {
      style: "lower-roman",
      startMode: "restart",
      start: 1,
      prefix: "",
    };

    expect(
      normalizeZonePageNumberingRule(
        {
          style: "invalid" as PageNumberStyle,
          startMode: "bad" as "restart",
          start: 0,
          prefix: null as unknown as string,
        },
        fallback
      )
    ).toEqual({
      style: "lower-roman",
      startMode: "restart",
      start: 1,
      prefix: "",
    });

    expect(
      normalizeZonePageNumberingRule({ start: -10 }, fallback).start
    ).toBe(1);
    expect(
      normalizeZonePageNumberingRule({ start: 4.9 }, fallback).start
    ).toBe(4);
    expect(
      normalizeZonePageNumberingRule({ start: 50000 }, fallback).start
    ).toBe(9999);
    expect(
      normalizeZonePageNumberingRule({ start: Number.NaN }, fallback).start
    ).toBe(1);

    expect(resolveZonePageNumberingConfig()).toEqual(DEFAULT_ZONE_PAGE_NUMBERING);
  });

  it("numbers front as lower-roman from i, main as decimal from 1, and back continuing from main by default", () => {
    const pages: readonly ZonePageKind[] = [
      "cover",
      "front",
      "front",
      "front",
      "main",
      "main",
      "back",
      "back",
      "backcover",
    ];

    expect(computeZonePageNumbers(pages)).toEqual([
      { kind: "cover", pageNumber: null, label: null, totalLabel: null },
      { kind: "front", pageNumber: 1, label: "i", totalLabel: "iii" },
      { kind: "front", pageNumber: 2, label: "ii", totalLabel: "iii" },
      { kind: "front", pageNumber: 3, label: "iii", totalLabel: "iii" },
      { kind: "main", pageNumber: 1, label: "1", totalLabel: "4" },
      { kind: "main", pageNumber: 2, label: "2", totalLabel: "4" },
      { kind: "back", pageNumber: 3, label: "3", totalLabel: "4" },
      { kind: "back", pageNumber: 4, label: "4", totalLabel: "4" },
      { kind: "backcover", pageNumber: null, label: null, totalLabel: null },
    ]);
  });

  it("supports custom restart, start offset, none style, and prefix per zone", () => {
    const pages: readonly ZonePageKind[] = [
      "front",
      "front",
      "main",
      "main",
      "back",
      "back",
    ];

    expect(
      computeZonePageNumbers(pages, {
        front: { style: "none" },
        main: { start: 5 },
        back: { startMode: "restart", start: 1, prefix: "A-" },
      })
    ).toEqual([
      { kind: "front", pageNumber: null, label: null, totalLabel: null },
      { kind: "front", pageNumber: null, label: null, totalLabel: null },
      { kind: "main", pageNumber: 5, label: "5", totalLabel: "6" },
      { kind: "main", pageNumber: 6, label: "6", totalLabel: "6" },
      { kind: "back", pageNumber: 1, label: "A-1", totalLabel: "A-2" },
      { kind: "back", pageNumber: 2, label: "A-2", totalLabel: "A-2" },
    ]);
  });

  it("handles empty pages, back-only continue mode, and large page numbers without mutating input", () => {
    expect(computeZonePageNumbers([])).toEqual([]);

    const backOnly: ZonePageKind[] = ["cover", "back", "back"];
    const snapshot = [...backOnly];
    expect(computeZonePageNumbers(backOnly)).toEqual([
      { kind: "cover", pageNumber: null, label: null, totalLabel: null },
      { kind: "back", pageNumber: 1, label: "1", totalLabel: "2" },
      { kind: "back", pageNumber: 2, label: "2", totalLabel: "2" },
    ]);
    expect(backOnly).toEqual(snapshot);

    expect(
      computeZonePageNumbers(["front", "front"], {
        front: { style: "lower-roman", start: 3999, prefix: "F-" },
      })
    ).toEqual([
      { kind: "front", pageNumber: 3999, label: "F-mmmcmxcix", totalLabel: "F-4000" },
      { kind: "front", pageNumber: 4000, label: "F-4000", totalLabel: "F-4000" },
    ]);
  });
});

describe("zone page numbering override helpers (#161)", () => {
  it("sanitizes prefixes by stripping control characters, preserving spaces, and enforcing max length", () => {
    expect(sanitizeZonePagePrefix("A-")).toBe("A-");
    expect(sanitizeZonePagePrefix("App ")).toBe("App ");
    expect(sanitizeZonePagePrefix("A-\r\n\t\x00B")).toBe("A-B");
    expect(sanitizeZonePagePrefix("x".repeat(MAX_ZONE_PAGE_PREFIX_LENGTH + 10))).toHaveLength(
      MAX_ZONE_PAGE_PREFIX_LENGTH
    );
    expect(sanitizeZonePagePrefix(123, "fallback")).toBe("fallback");
    expect(sanitizeZonePagePrefix(null, "fallback")).toBe("fallback");
  });

  it("compacts and updates overrides while removing default-matching fields", () => {
    expect(compactZonePageNumberingOverrides(DEFAULT_ZONE_PAGE_NUMBERING)).toBeUndefined();

    const step1 = updateZonePageNumberingOverrides(undefined, "back", {
      startMode: "restart",
      prefix: "A-",
    });
    expect(step1).toEqual({
      back: { startMode: "restart", prefix: "A-" },
    });

    const step2 = updateZonePageNumberingOverrides(step1, "front", {
      style: "none",
    });
    expect(step2).toEqual({
      front: { style: "none" },
      back: { startMode: "restart", prefix: "A-" },
    });

    const step3 = updateZonePageNumberingOverrides(step2, "front", {
      style: "lower-roman",
    });
    expect(step3).toEqual({
      back: { startMode: "restart", prefix: "A-" },
    });

    const resetAll = updateZonePageNumberingOverrides(step3, "back", {
      startMode: "continue",
      prefix: "",
    });
    expect(resetAll).toBeUndefined();
  });

  it("compares zone page numbering overrides semantically", () => {
    expect(areZonePageNumberingOverridesEqual(undefined, undefined)).toBe(true);
    expect(
      areZonePageNumberingOverridesEqual(undefined, {
        front: { style: "lower-roman", startMode: "restart", start: 1, prefix: "" },
      })
    ).toBe(true);
    expect(
      areZonePageNumberingOverridesEqual(
        { back: { startMode: "restart", prefix: "A-" } },
        { back: { startMode: "restart", prefix: "A-" } }
      )
    ).toBe(true);
    expect(
      areZonePageNumberingOverridesEqual(
        { back: { startMode: "restart", prefix: "A-" } },
        { back: { startMode: "restart", prefix: "B-" } }
      )
    ).toBe(false);
    expect(
      areZonePageNumberingOverridesEqual(undefined, { front: { style: "none" } })
    ).toBe(false);
  });
});

describe("legacy page numbering migration and unified non-zone computation (#175)", () => {
  it("migrates legacy frontmatter_page_number, page_number_mode, and body_page_start to zone overrides", () => {
    expect(hasLegacyPageNumberingFields({})).toBe(false);
    expect(hasLegacyPageNumberingFields({ frontmatter_page_number: "none" })).toBe(true);

    expect(
      migrateLegacyPageNumbering({
        frontmatter_page_number: "none",
        page_number_mode: "body-reset",
        body_page_start: 1,
      })
    ).toEqual({ front: { style: "none" } });

    expect(
      migrateLegacyPageNumbering({
        frontmatter_page_number: "lower-roman",
        page_number_mode: "body-reset",
        body_page_start: 1,
      })
    ).toBeUndefined();

    expect(
      migrateLegacyPageNumbering({
        frontmatter_page_number: "upper-roman",
        page_number_mode: "continuous",
        body_page_start: 5,
      })
    ).toEqual({
      front: { style: "upper-roman", start: 5 },
      main: { startMode: "continue", start: 5 },
    });

    expect(
      migrateLegacyPageNumbering({
        body_page_start: 3,
      })
    ).toEqual({
      front: { style: "none" },
      main: { start: 3 },
    });
  });

  it("prefers explicit zone_page_numbering (including empty/default object) over legacy fields", () => {
    const resolved = resolvePageNumberingConfig({
      frontmatter_page_number: "none",
      page_number_mode: "continuous",
      body_page_start: 9,
      zone_page_numbering: {},
    });
    expect(resolved).toEqual(DEFAULT_ZONE_PAGE_NUMBERING);
  });

  it("computes non-zone page numbers from zone_page_numbering including main style none and prefixes", () => {
    const pages: readonly PageKind[] = ["cover", "frontmatter", "body", "body", "backcover"];

    expect(
      computePageNumbers(pages, {
        zone_page_numbering: { front: { style: "none" } },
      })
    ).toEqual([
      { kind: "cover", label: null, totalLabel: null },
      { kind: "frontmatter", label: null, totalLabel: null },
      { kind: "body", label: "1", totalLabel: "2" },
      { kind: "body", label: "2", totalLabel: "2" },
      { kind: "backcover", label: null, totalLabel: null },
    ]);

    expect(
      computePageNumbers(pages, {
        zone_page_numbering: { main: { style: "none" } },
      })
    ).toEqual([
      { kind: "cover", label: null, totalLabel: null },
      { kind: "frontmatter", label: "i", totalLabel: "i" },
      { kind: "body", label: null, totalLabel: null },
      { kind: "body", label: null, totalLabel: null },
      { kind: "backcover", label: null, totalLabel: null },
    ]);

    expect(
      computePageNumbers(pages, {
        zone_page_numbering: {
          front: { style: "lower-roman", prefix: "F-" },
          main: { style: "decimal", startMode: "continue", prefix: "P-" },
        },
      })
    ).toEqual([
      { kind: "cover", label: null, totalLabel: null },
      { kind: "frontmatter", label: "F-i", totalLabel: "F-iii" },
      { kind: "body", label: "P-2", totalLabel: "P-3" },
      { kind: "body", label: "P-3", totalLabel: "P-3" },
      { kind: "backcover", label: null, totalLabel: null },
    ]);
  });
});

describe("unified page numbering engine table-driven tests (#189)", () => {
  interface UnifiedTableCase {
    name: string;
    pages: readonly ZonePageKind[];
    overrides?: ZonePageNumberingOverrides;
    expected: ReadonlyArray<ComputedZonePageNumber>;
  }

  const tableCases: readonly UnifiedTableCase[] = [
    {
      name: "default rules across front(restart)/main(restart)/back(continue)",
      pages: ["cover", "front", "front", "main", "main", "back", "backcover"],
      expected: [
        { kind: "cover", pageNumber: null, label: null, totalLabel: null },
        { kind: "front", pageNumber: 1, label: "i", totalLabel: "ii" },
        { kind: "front", pageNumber: 2, label: "ii", totalLabel: "ii" },
        { kind: "main", pageNumber: 1, label: "1", totalLabel: "3" },
        { kind: "main", pageNumber: 2, label: "2", totalLabel: "3" },
        { kind: "back", pageNumber: 3, label: "3", totalLabel: "3" },
        { kind: "backcover", pageNumber: null, label: null, totalLabel: null },
      ],
    },
    {
      name: "all zones continuous with style and prefix transitions (lower-roman -> decimal -> upper-roman)",
      pages: ["front", "front", "main", "main", "back", "back"],
      overrides: {
        front: { style: "lower-roman", startMode: "restart", start: 1, prefix: "F-" },
        main: { style: "decimal", startMode: "continue", start: 1, prefix: "M-" },
        back: { style: "upper-roman", startMode: "continue", start: 1, prefix: "B-" },
      },
      expected: [
        { kind: "front", pageNumber: 1, label: "F-i", totalLabel: "F-vi" },
        { kind: "front", pageNumber: 2, label: "F-ii", totalLabel: "F-vi" },
        { kind: "main", pageNumber: 3, label: "M-3", totalLabel: "M-6" },
        { kind: "main", pageNumber: 4, label: "M-4", totalLabel: "M-6" },
        { kind: "back", pageNumber: 5, label: "B-V", totalLabel: "B-VI" },
        { kind: "back", pageNumber: 6, label: "B-VI", totalLabel: "B-VI" },
      ],
    },
    {
      name: "all zones independent restart with custom starts and prefixes",
      pages: ["front", "front", "main", "main", "back", "back"],
      overrides: {
        front: { style: "upper-roman", startMode: "restart", start: 4, prefix: "序-" },
        main: { style: "decimal", startMode: "restart", start: 10, prefix: "P-" },
        back: { style: "lower-roman", startMode: "restart", start: 2, prefix: "付-" },
      },
      expected: [
        { kind: "front", pageNumber: 4, label: "序-IV", totalLabel: "序-V" },
        { kind: "front", pageNumber: 5, label: "序-V", totalLabel: "序-V" },
        { kind: "main", pageNumber: 10, label: "P-10", totalLabel: "P-11" },
        { kind: "main", pageNumber: 11, label: "P-11", totalLabel: "P-11" },
        { kind: "back", pageNumber: 2, label: "付-ii", totalLabel: "付-iii" },
        { kind: "back", pageNumber: 3, label: "付-iii", totalLabel: "付-iii" },
      ],
    },
    {
      name: "front none (hidden counter) -> main continue -> back continue",
      pages: ["front", "front", "main", "main", "back"],
      overrides: {
        front: { style: "none", startMode: "restart", start: 1, prefix: "X-" },
        main: { style: "decimal", startMode: "continue", start: 1, prefix: "" },
        back: { style: "upper-roman", startMode: "continue", start: 1, prefix: "A-" },
      },
      expected: [
        { kind: "front", pageNumber: null, label: null, totalLabel: null },
        { kind: "front", pageNumber: null, label: null, totalLabel: null },
        { kind: "main", pageNumber: 3, label: "3", totalLabel: "5" },
        { kind: "main", pageNumber: 4, label: "4", totalLabel: "5" },
        { kind: "back", pageNumber: 5, label: "A-V", totalLabel: "A-V" },
      ],
    },
    {
      name: "front none with custom start -> main continue inherits offset",
      pages: ["front", "front", "main", "main"],
      overrides: {
        front: { style: "none", startMode: "restart", start: 10 },
        main: { style: "decimal", startMode: "continue", start: 1 },
      },
      expected: [
        { kind: "front", pageNumber: null, label: null, totalLabel: null },
        { kind: "front", pageNumber: null, label: null, totalLabel: null },
        { kind: "main", pageNumber: 12, label: "12", totalLabel: "13" },
        { kind: "main", pageNumber: 13, label: "13", totalLabel: "13" },
      ],
    },
    {
      name: "main none (hidden counter) between continuing front and back",
      pages: ["front", "main", "main", "back"],
      overrides: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "none", startMode: "continue", start: 1 },
        back: { style: "decimal", startMode: "continue", start: 1 },
      },
      expected: [
        { kind: "front", pageNumber: 1, label: "i", totalLabel: "iv" },
        { kind: "main", pageNumber: null, label: null, totalLabel: null },
        { kind: "main", pageNumber: null, label: null, totalLabel: null },
        { kind: "back", pageNumber: 4, label: "4", totalLabel: "4" },
      ],
    },
    {
      name: "trailing back none with continue advances segment totalLabel for preceding zones",
      pages: ["front", "main", "back", "back"],
      overrides: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "continue", start: 1 },
        back: { style: "none", startMode: "continue", start: 1 },
      },
      expected: [
        { kind: "front", pageNumber: 1, label: "i", totalLabel: "iv" },
        { kind: "main", pageNumber: 2, label: "2", totalLabel: "4" },
        { kind: "back", pageNumber: null, label: null, totalLabel: null },
        { kind: "back", pageNumber: null, label: null, totalLabel: null },
      ],
    },
    {
      name: "main none with restart isolates front segment and feeds back continue",
      pages: ["front", "front", "main", "main", "back", "back"],
      overrides: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "none", startMode: "restart", start: 5 },
        back: { style: "decimal", startMode: "continue", start: 1, prefix: "B-" },
      },
      expected: [
        { kind: "front", pageNumber: 1, label: "i", totalLabel: "ii" },
        { kind: "front", pageNumber: 2, label: "ii", totalLabel: "ii" },
        { kind: "main", pageNumber: null, label: null, totalLabel: null },
        { kind: "main", pageNumber: null, label: null, totalLabel: null },
        { kind: "back", pageNumber: 7, label: "B-7", totalLabel: "B-8" },
        { kind: "back", pageNumber: 8, label: "B-8", totalLabel: "B-8" },
      ],
    },
    {
      name: "empty front zone with main continue uses main.start",
      pages: ["cover", "main", "main", "back"],
      overrides: {
        front: { style: "lower-roman", start: 9 },
        main: { style: "decimal", startMode: "continue", start: 5, prefix: "M-" },
        back: { style: "decimal", startMode: "continue", start: 1, prefix: "B-" },
      },
      expected: [
        { kind: "cover", pageNumber: null, label: null, totalLabel: null },
        { kind: "main", pageNumber: 5, label: "M-5", totalLabel: "M-7" },
        { kind: "main", pageNumber: 6, label: "M-6", totalLabel: "M-7" },
        { kind: "back", pageNumber: 7, label: "B-7", totalLabel: "B-7" },
      ],
    },
    {
      name: "empty main zone with back continue continues directly from front",
      pages: ["front", "front", "back", "back"],
      overrides: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 10 },
        back: { style: "decimal", startMode: "continue", start: 1 },
      },
      expected: [
        { kind: "front", pageNumber: 1, label: "i", totalLabel: "iv" },
        { kind: "front", pageNumber: 2, label: "ii", totalLabel: "iv" },
        { kind: "back", pageNumber: 3, label: "3", totalLabel: "4" },
        { kind: "back", pageNumber: 4, label: "4", totalLabel: "4" },
      ],
    },
    {
      name: "empty main zone with back restart keeps front and back independent",
      pages: ["front", "front", "back", "back"],
      overrides: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        back: { style: "upper-roman", startMode: "restart", start: 3, prefix: "A-" },
      },
      expected: [
        { kind: "front", pageNumber: 1, label: "i", totalLabel: "ii" },
        { kind: "front", pageNumber: 2, label: "ii", totalLabel: "ii" },
        { kind: "back", pageNumber: 3, label: "A-III", totalLabel: "A-IV" },
        { kind: "back", pageNumber: 4, label: "A-IV", totalLabel: "A-IV" },
      ],
    },
    {
      name: "empty back zone with front+main continue",
      pages: ["front", "main", "main"],
      overrides: {
        front: { style: "lower-roman", startMode: "continue", start: 3 },
        main: { style: "decimal", startMode: "continue", start: 1 },
        back: { style: "decimal", startMode: "restart", start: 1 },
      },
      expected: [
        { kind: "front", pageNumber: 3, label: "iii", totalLabel: "v" },
        { kind: "main", pageNumber: 4, label: "4", totalLabel: "5" },
        { kind: "main", pageNumber: 5, label: "5", totalLabel: "5" },
      ],
    },
    {
      name: "back-only with continue falls back to back.start",
      pages: ["cover", "back", "back", "backcover"],
      overrides: {
        back: { style: "upper-roman", startMode: "continue", start: 4, prefix: "App-" },
      },
      expected: [
        { kind: "cover", pageNumber: null, label: null, totalLabel: null },
        { kind: "back", pageNumber: 4, label: "App-IV", totalLabel: "App-V" },
        { kind: "back", pageNumber: 5, label: "App-V", totalLabel: "App-V" },
        { kind: "backcover", pageNumber: null, label: null, totalLabel: null },
      ],
    },
    {
      name: "front-only with all styles none produces all nulls",
      pages: ["front", "front"],
      overrides: {
        front: { style: "none", startMode: "restart", start: 5, prefix: "F-" },
      },
      expected: [
        { kind: "front", pageNumber: null, label: null, totalLabel: null },
        { kind: "front", pageNumber: null, label: null, totalLabel: null },
      ],
    },
    {
      name: "empty zones (covers only)",
      pages: ["cover", "backcover"],
      overrides: {
        front: { style: "decimal", start: 2 },
        main: { style: "decimal", startMode: "continue", start: 3 },
        back: { style: "decimal", startMode: "continue", start: 4 },
      },
      expected: [
        { kind: "cover", pageNumber: null, label: null, totalLabel: null },
        { kind: "backcover", pageNumber: null, label: null, totalLabel: null },
      ],
    },
    {
      name: "Roman numeral boundary 3999 -> 4000 across continuing zones",
      pages: ["front", "main", "back"],
      overrides: {
        front: { style: "lower-roman", start: 3999, prefix: "f-" },
        main: { style: "upper-roman", startMode: "continue", prefix: "m-" },
        back: { style: "decimal", startMode: "continue", prefix: "b-" },
      },
      expected: [
        { kind: "front", pageNumber: 3999, label: "f-mmmcmxcix", totalLabel: "f-4001" },
        { kind: "main", pageNumber: 4000, label: "m-4000", totalLabel: "m-4001" },
        { kind: "back", pageNumber: 4001, label: "b-4001", totalLabel: "b-4001" },
      ],
    },
  ];

  it.each(tableCases)("$name", ({ pages, overrides, expected }) => {
    const unified = computeUnifiedPageNumbers(pages, { zone_page_numbering: overrides });
    const wrapped = computeZonePageNumbers(pages, overrides);
    expect(unified).toEqual(expected);
    expect(wrapped).toEqual(expected);
  });

  it("matches computePageNumbers wrapper across legacy and zone configs", () => {
    const pageKinds: readonly PageKind[] = ["cover", "frontmatter", "frontmatter", "body", "body", "backcover"];
    const configs: readonly PageNumberingConfig[] = [
      {},
      { frontmatter_page_number: "lower-roman", page_number_mode: "body-reset", body_page_start: 1 },
      { frontmatter_page_number: "upper-roman", page_number_mode: "continuous", body_page_start: 4 },
      { frontmatter_page_number: "none", page_number_mode: "continuous", body_page_start: 1 },
      {
        zone_page_numbering: {
          front: { style: "lower-roman", start: 2, prefix: "F-" },
          main: { style: "decimal", startMode: "continue", prefix: "P-" },
        },
      },
    ];

    for (const config of configs) {
      const fromUnified = computeUnifiedPageNumbers(pageKinds, config).map(({ kind, label, totalLabel }) => ({
        kind,
        label,
        totalLabel,
      }));
      expect(computePageNumbers(pageKinds, config)).toEqual(fromUnified);
    }
  });

  it("handles omitted config and defensive runtime inputs safely", () => {
    expect(computeUnifiedPageNumbers(["front", "main"])).toEqual([
      { kind: "front", pageNumber: 1, label: "i", totalLabel: "i" },
      { kind: "main", pageNumber: 1, label: "1", totalLabel: "1" },
    ]);
    expect(computeUnifiedPageNumbers(["main"], undefined as unknown as PageNumberingConfig)).toEqual([
      { kind: "main", pageNumber: 1, label: "1", totalLabel: "1" },
    ]);
    expect(computeUnifiedPageNumbers(["unknown" as UnifiedPageKind, "main"])).toEqual([
      { kind: "unknown" as UnifiedPageKind, pageNumber: null, label: null, totalLabel: null },
      { kind: "main", pageNumber: 1, label: "1", totalLabel: "1" },
    ]);
  });
});

describe("page numbering invariants (#189)", () => {
  const styles: readonly PageNumberStyle[] = ["none", "decimal", "lower-roman", "upper-roman"];
  const startModes: readonly ZonePageStartMode[] = ["restart", "continue"];
  const pageSequences: readonly (readonly UnifiedPageKind[])[] = [
    [],
    ["cover", "backcover"],
    ["front", "front", "main", "main", "back", "back"],
    ["cover", "front", "cover", "front", "main", "backcover", "main", "back", "backcover"],
    ["main", "main", "back"],
    ["front", "back", "back"],
    ["front", "main"],
    ["back", "back"],
    ["cover", "frontmatter", "frontmatter", "body", "body", "backcover"],
    ["main", "back", "main", "back"],
  ];

  const ruleMatrix: readonly ZonePageNumberingOverrides[] = [
    {},
    ...styles.map((style) => ({
      front: { style, startMode: "restart" as const, start: 1, prefix: "F-" },
      main: { style: "decimal" as const, startMode: "continue" as const, start: 3, prefix: "M-" },
      back: { style: "upper-roman" as const, startMode: "continue" as const, start: 5, prefix: "B-" },
    })),
    ...startModes.flatMap((mainMode) =>
      startModes.map((backMode) => ({
        front: { style: "lower-roman" as const, startMode: "restart" as const, start: 2, prefix: "" },
        main: { style: "decimal" as const, startMode: mainMode, start: 5, prefix: "P-" },
        back: { style: "upper-roman" as const, startMode: backMode, start: 10, prefix: "A-" },
      }))
    ),
    {
      front: { style: "none", startMode: "restart", start: 4, prefix: "F-" },
      main: { style: "none", startMode: "continue", start: 2, prefix: "M-" },
      back: { style: "decimal", startMode: "continue", start: 1, prefix: "B-" },
    },
    {
      front: { style: "lower-roman", startMode: "continue", start: 3999, prefix: "p." },
      main: { style: "none", startMode: "continue", start: 1, prefix: "" },
      back: { style: "upper-roman", startMode: "restart", start: 1, prefix: "" },
    },
  ];

  function toZone(kind: UnifiedPageKind): "front" | "main" | "back" | null {
    if (kind === "front" || kind === "frontmatter") return "front";
    if (kind === "main" || kind === "body") return "main";
    if (kind === "back") return "back";
    return null;
  }

  it("holds cover/backcover nullity, non-mutation, intra-segment monotonicity, and totalLabel consistency across combinations", () => {
    for (const overrides of ruleMatrix) {
      const config: PageNumberingConfig = { zone_page_numbering: overrides };
      const resolved = resolvePageNumberingConfig(config);

      for (const rawPages of pageSequences) {
        const pages = [...rawPages];
        const pagesSnapshot = [...pages];
        const configSnapshot = JSON.stringify(config);

        const result = computeUnifiedPageNumbers(pages, config);

        // Invariant: input array & config are never mutated
        expect(pages).toEqual(pagesSnapshot);
        expect(JSON.stringify(config)).toBe(configSnapshot);

        // Invariant: length and kind preservation
        expect(result).toHaveLength(pages.length);

        // Partition into segments and track expected counter per page
        let activeZone: "front" | "main" | "back" | null = null;
        let expectedCounter = 0;
        let currentSegment: Array<{
          zone: "front" | "main" | "back";
          counter: number;
          entry: (typeof result)[number];
        }> = [];
        const segments: Array<typeof currentSegment> = [];

        for (let i = 0; i < pages.length; i++) {
          const entry = result[i];
          expect(entry.kind).toBe(pages[i]);

          const zone = toZone(pages[i]);
          if (zone === null) {
            // Invariant: cover / backcover always produce null
            expect(entry.pageNumber).toBeNull();
            expect(entry.label).toBeNull();
            expect(entry.totalLabel).toBeNull();
            continue;
          }

          const rule = resolved[zone];
          if (zone !== activeZone) {
            if (activeZone === null || rule.startMode === "restart") {
              if (currentSegment.length > 0) segments.push(currentSegment);
              currentSegment = [];
              expectedCounter = rule.start;
            } else {
              expectedCounter += 1;
            }
            activeZone = zone;
          } else {
            expectedCounter += 1;
          }

          currentSegment.push({ zone, counter: expectedCounter, entry });
        }
        if (currentSegment.length > 0) segments.push(currentSegment);

        for (const segment of segments) {
          const segmentEnd = segment[segment.length - 1].counter;
          let prevVisibleNumber: number | null = null;
          const totalByStylePrefix = new Map<string, string>();

          for (const { zone, counter, entry } of segment) {
            const rule = resolved[zone];
            if (rule.style === "none") {
              expect(entry.pageNumber).toBeNull();
              expect(entry.label).toBeNull();
              expect(entry.totalLabel).toBeNull();
              continue;
            }

            // Invariant: strictly increasing within segment & exact counter match
            expect(entry.pageNumber).toBe(counter);
            if (prevVisibleNumber !== null) {
              expect(entry.pageNumber!).toBeGreaterThan(prevVisibleNumber);
            }
            prevVisibleNumber = entry.pageNumber!;

            // Invariant: label and totalLabel match segment end formatted with own style/prefix
            const expectedLabel = formatPageNumber(counter, rule.style, rule.prefix);
            const expectedTotal = formatPageNumber(segmentEnd, rule.style, rule.prefix);
            expect(entry.label).toBe(expectedLabel);
            expect(entry.totalLabel).toBe(expectedTotal);
            expect(entry.pageNumber!).toBeLessThanOrEqual(segmentEnd);

            // Invariant: same style+prefix within a segment yields identical totalLabel
            const key = `${rule.style}\0${rule.prefix}`;
            if (totalByStylePrefix.has(key)) {
              expect(entry.totalLabel).toBe(totalByStylePrefix.get(key));
            } else {
              totalByStylePrefix.set(key, entry.totalLabel!);
            }
          }
        }
      }
    }
  });
});

describe("2-zone frontmatter/mainmatter without backmatter (#198)", () => {
  const twoZonePages: readonly ZonePageKind[] = [
    "cover",
    "front", // TOC (1p)
    "front", // frontmatter p1
    "front", // frontmatter p2
    "front", // frontmatter p3
    ...Array.from({ length: 18 }, (): ZonePageKind => "main"),
  ];

  const expectedTwoZoneDefault: ComputedZonePageNumber[] = [
    { kind: "cover", pageNumber: null, label: null, totalLabel: null },
    { kind: "front", pageNumber: 1, label: "i", totalLabel: "iv" },
    { kind: "front", pageNumber: 2, label: "ii", totalLabel: "iv" },
    { kind: "front", pageNumber: 3, label: "iii", totalLabel: "iv" },
    { kind: "front", pageNumber: 4, label: "iv", totalLabel: "iv" },
    ...Array.from({ length: 18 }, (_, i): ComputedZonePageNumber => ({
      kind: "main",
      pageNumber: i + 1,
      label: String(i + 1),
      totalLabel: "18",
    })),
  ];

  it("numbers main sequentially 1..18 without jumping to 5 after cover + 1p TOC + 3p front", () => {
    const configs: readonly PageNumberingConfig[] = [
      {},
      {
        frontmatter_page_number: "lower-roman",
        page_number_mode: "body-reset",
        body_page_start: 1,
      },
      {
        zone_page_numbering: {
          front: { style: "lower-roman", startMode: "restart", start: 1 },
          main: { style: "decimal", startMode: "restart", start: 1 },
        },
      },
    ];

    for (const config of configs) {
      const result = computeUnifiedPageNumbers(twoZonePages, config);
      expect(result).toEqual(expectedTwoZoneDefault);
      expect(result[5].label).toBe("1");
      expect(result[6].label).toBe("2");
      expect(result[22].label).toBe("18");
    }

    expect(
      computeZonePageNumbers(twoZonePages, {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
      })
    ).toEqual(expectedTwoZoneDefault);
  });

  it("keeps main sequential from 1 (or custom start) when front style is none in 2-zone docs", () => {
    const hiddenFront = computeUnifiedPageNumbers(twoZonePages, {
      zone_page_numbering: {
        front: { style: "none", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
      },
    });
    expect(hiddenFront.slice(0, 5).every((entry) => entry.label === null)).toBe(true);
    expect(hiddenFront.slice(5).map((entry) => entry.label)).toEqual(
      Array.from({ length: 18 }, (_, i) => String(i + 1))
    );

    const customMainStart = computeUnifiedPageNumbers(twoZonePages, {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 5 },
      },
    });
    expect(customMainStart.slice(5).map((entry) => entry.label)).toEqual(
      Array.from({ length: 18 }, (_, i) => String(i + 5))
    );
    expect(customMainStart[5].totalLabel).toBe("22");
  });

  it("recognizes 2-zone frontmatter/mainmatter without backmatter as explicit zones", () => {
    const zones: readonly DocumentZone[] = [
      { zone: "front", startLine: 2, endLine: 40, directiveLine: 1, content: "front" },
      { zone: "main", startLine: 42, endLine: 400, directiveLine: 41, content: "main" },
    ];
    expect(hasExplicitDocumentZones(zones)).toBe(true);
  });
});
