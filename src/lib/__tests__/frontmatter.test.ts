import { describe, it, expect } from "vitest";
import {
  parseMarkdownDocument,
  serializeFrontmatter,
  updateMarkdownFrontmatter,
} from "@/lib/frontmatter";
import {
  compactZonePageNumberingOverrides,
  DEFAULT_ZONE_PAGE_NUMBERING,
  resolvePageNumberingConfig,
} from "@/lib/page-numbering";
import { DEFAULT_FRONTMATTER } from "@/types/document";

describe("frontmatter", () => {
  it("returns default frontmatter when YAML block is absent", () => {
    const parsed = parseMarkdownDocument("# Hello\n\nBody text");
    expect(parsed.hasFrontmatter).toBe(false);
    expect(parsed.frontmatter).toEqual(DEFAULT_FRONTMATTER);
    expect(parsed.body).toBe("# Hello\n\nBody text");
  });

  it("normalizes and clamps frontmatter values", () => {
    const md = `---
title: "セキュリティ診断報告書"
page_size: "INVALID_SIZE"
font_size: 99
line_height: 0.5
heading_highlight: "solid"
cover_overlay: "dark-fade"
primary_color: "#1e3a8a"
accent_color: "not-a-hex"
---

# 本文
`;
    const parsed = parseMarkdownDocument(md);
    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.frontmatter.title).toBe("セキュリティ診断報告書");
    expect(parsed.frontmatter.page_size).toBe(DEFAULT_FRONTMATTER.page_size);
    expect(parsed.frontmatter.font_size).toBe(12);
    expect(parsed.frontmatter.line_height).toBe(1.4);
    expect(parsed.frontmatter.heading_highlight).toBe("solid");
    expect(parsed.frontmatter.cover_overlay).toBe("dark-fade");
    expect(parsed.frontmatter.primary_color).toBe("#1e3a8a");
    expect(parsed.frontmatter.accent_color).toBe("");
  });

  it("round-trips frontmatter serialization and updates body cleanly", () => {
    const nextFm = {
      ...DEFAULT_FRONTMATTER,
      title: "テスト文書",
      heading_highlight: "none" as const,
    };
    const serialized = serializeFrontmatter(nextFm);
    const updated = updateMarkdownFrontmatter("# 見出し\n\n段落", nextFm);

    expect(updated.startsWith(serialized)).toBe(true);
    const reparsed = parseMarkdownDocument(updated);
    expect(reparsed.frontmatter.title).toBe("テスト文書");
    expect(reparsed.frontmatter.heading_highlight).toBe("none");
    expect(reparsed.body.trim()).toBe("# 見出し\n\n段落");
  });

  it("opens legacy documents without zone_page_numbering using defaults and omits default values on serialize (#161)", () => {
    const legacyMd = `---
title: "旧形式文書"
---

# 本文
`;
    const parsed = parseMarkdownDocument(legacyMd);
    expect(parsed.frontmatter.zone_page_numbering).toBeUndefined();

    const serialized = serializeFrontmatter(parsed.frontmatter);
    expect(serialized).not.toContain("zone_page_numbering");
  });

  it("round-trips custom zone_page_numbering through YAML serialization and parsing (#161)", () => {
    const nextFm = {
      ...DEFAULT_FRONTMATTER,
      zone_page_numbering: {
        front: { style: "decimal" as const, prefix: "F-" },
        main: { startMode: "continue" as const },
        back: { style: "lower-roman" as const, startMode: "restart" as const, prefix: "A-" },
      },
    };
    const updated = updateMarkdownFrontmatter("# 本文", nextFm);
    expect(updated).toContain("zone_page_numbering:");

    const reparsed = parseMarkdownDocument(updated);
    expect(reparsed.frontmatter.zone_page_numbering).toEqual({
      front: { style: "decimal", prefix: "F-" },
      main: { startMode: "continue" },
      back: { style: "lower-roman", startMode: "restart", prefix: "A-" },
    });
  });

  it("normalizes and sanitizes invalid zone_page_numbering YAML values safely (#161)", () => {
    const invalidRoot = parseMarkdownDocument(`---
title: "Invalid Root"
zone_page_numbering: "not-an-object"
---

# Body
`);
    expect(invalidRoot.frontmatter.zone_page_numbering).toBeUndefined();

    const partialMd = `---
title: "Partial"
zone_page_numbering:
  front:
    style: "arabic"
    start_mode: "continue"
    prefix: "P-\\n1"
  main:
    style: "invalid-style"
    startMode: "bogus"
  back:
    style: false
    startMode: "restart"
    prefix: "付録-"
  extra_zone:
    style: "none"
---

# Body
`;
    const parsed = parseMarkdownDocument(partialMd);
    expect(parsed.frontmatter.zone_page_numbering).toEqual({
      front: { style: "decimal", startMode: "continue", prefix: "P-1" },
      back: { style: "none", startMode: "restart", prefix: "付録-" },
    });
  });

  it("resolves legacy page numbering keys into zone config while preserving roundtrip invariants (#175)", () => {
    const legacyMd = `---
title: "Legacy Page Numbering"
frontmatter_page_number: "upper-roman"
page_number_mode: "continuous"
body_page_start: 5
---

# Body
`;
    const parsed = parseMarkdownDocument(legacyMd);
    expect(parsed.frontmatter.frontmatter_page_number).toBe("upper-roman");
    expect(parsed.frontmatter.page_number_mode).toBe("continuous");
    expect(parsed.frontmatter.body_page_start).toBe(5);
    expect(parsed.frontmatter.zone_page_numbering).toBeUndefined();
    expect(
      compactZonePageNumberingOverrides(resolvePageNumberingConfig(parsed.frontmatter))
    ).toEqual({
      front: { style: "upper-roman", start: 5 },
      main: { startMode: "continue", start: 5 },
    });

    const roundtripped = parseMarkdownDocument(
      updateMarkdownFrontmatter("# Body", parsed.frontmatter)
    );
    expect(roundtripped.frontmatter).toEqual(parsed.frontmatter);
  });

  it("normalizes false and out-of-range legacy page numbering fields and maps none to front.style='none' (#175)", () => {
    const legacyNoneMd = `---
title: "Legacy None"
frontmatter_page_number: false
page_number_mode: "invalid-mode"
body_page_start: -5
---

# Body
`;
    const parsed = parseMarkdownDocument(legacyNoneMd);
    expect(parsed.frontmatter.frontmatter_page_number).toBe("none");
    expect(parsed.frontmatter.page_number_mode).toBe("body-reset");
    expect(parsed.frontmatter.body_page_start).toBe(1);
    expect(
      compactZonePageNumberingOverrides(resolvePageNumberingConfig(parsed.frontmatter))
    ).toEqual({
      front: { style: "none" },
    });
  });

  it("does not overwrite explicit default-matching zone_page_numbering with legacy defaults (#175)", () => {
    const mixedMd = `---
title: "Mixed Config"
frontmatter_page_number: "none"
page_number_mode: "body-reset"
body_page_start: 1
zone_page_numbering:
  front:
    style: "lower-roman"
---

# Body
`;
    const parsed = parseMarkdownDocument(mixedMd);
    expect(parsed.frontmatter.zone_page_numbering).toBeUndefined();
    expect(parsed.frontmatter.frontmatter_page_number).toBe("lower-roman");
    expect(resolvePageNumberingConfig(parsed.frontmatter)).toEqual(
      DEFAULT_ZONE_PAGE_NUMBERING
    );

    const updated = updateMarkdownFrontmatter("# Body", parsed.frontmatter);
    expect(updated).not.toContain("zone_page_numbering:");

    const reparsed = parseMarkdownDocument(updated);
    expect(reparsed.frontmatter.zone_page_numbering).toBeUndefined();
    expect(resolvePageNumberingConfig(reparsed.frontmatter)).toEqual(
      DEFAULT_ZONE_PAGE_NUMBERING
    );

    const serializedDirect = serializeFrontmatter({
      ...DEFAULT_FRONTMATTER,
      frontmatter_page_number: "none",
      zone_page_numbering: { front: { style: "lower-roman" } },
    });
    const reparsedDirect = parseMarkdownDocument(`${serializedDirect}\n# Body`);
    expect(resolvePageNumberingConfig(reparsedDirect.frontmatter)).toEqual(
      DEFAULT_ZONE_PAGE_NUMBERING
    );
  });

  it("defaults date to an empty string when omitted and preserves explicit date (#227)", () => {
    expect(DEFAULT_FRONTMATTER.date).toBe("");

    const omitted = parseMarkdownDocument(`---
title: "日付省略文書"
---

# 本文
`);
    expect(omitted.frontmatter.date).toBe("");
    expect(omitted.frontmatter.date).not.toBe("2026-11-14");

    const explicit = parseMarkdownDocument(`---
title: "日付指定文書"
date: "2026-12-20"
---

# 本文
`);
    expect(explicit.frontmatter.date).toBe("2026-12-20");
  });

  it("defaults footnote_placement to 'footnote', normalizes invalid values, and round-trips 'endnote' (#355)", () => {
    expect(DEFAULT_FRONTMATTER.footnote_placement).toBe("footnote");

    const omitted = parseMarkdownDocument(`---
title: "脚注配置省略"
---

# 本文
`);
    expect(omitted.frontmatter.footnote_placement).toBe("footnote");

    const invalid = parseMarkdownDocument(`---
title: "脚注配置不正値"
footnote_placement: "chapter-end"
---

# 本文
`);
    expect(invalid.frontmatter.footnote_placement).toBe("footnote");

    const endnote = parseMarkdownDocument(`---
title: "文末注指定"
footnote_placement: "ENDNOTE"
---

# 本文
`);
    expect(endnote.frontmatter.footnote_placement).toBe("endnote");

    const serialized = serializeFrontmatter({
      ...DEFAULT_FRONTMATTER,
      footnote_placement: "endnote",
    });
    expect(serialized).toContain("footnote_placement: endnote");
    expect(parseMarkdownDocument(serialized).frontmatter.footnote_placement).toBe(
      "endnote"
    );

    const updated = updateMarkdownFrontmatter("# 本文", {
      ...DEFAULT_FRONTMATTER,
      footnote_placement: "footnote",
    });
    expect(updated).toContain("footnote_placement: footnote");
    expect(parseMarkdownDocument(updated).frontmatter.footnote_placement).toBe(
      "footnote"
    );
  });
});
