import { describe, it, expect } from "vitest";
import {
  parseMarkdownDocument,
  serializeFrontmatter,
  updateMarkdownFrontmatter,
} from "@/lib/frontmatter";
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
});
