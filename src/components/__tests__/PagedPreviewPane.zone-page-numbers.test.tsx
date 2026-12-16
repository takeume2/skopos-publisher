// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { applyBodyPageNumbers } from "../PagedPreviewPane";
import type { PageNumberingConfig } from "@/lib/page-numbering";

interface MockPageSpec {
  id: string;
  classes: string[];
  innerHtml?: string;
}

function buildPagedRoot(specs: MockPageSpec[]): HTMLDivElement {
  const root = document.createElement("div");
  const pagesEl = document.createElement("div");
  pagesEl.className = "pagedjs_pages";

  for (const spec of specs) {
    const pageEl = document.createElement("div");
    pageEl.id = spec.id;
    pageEl.className = ["pagedjs_page", ...spec.classes].join(" ");

    const area = document.createElement("div");
    area.className = "pagedjs_area";
    if (spec.innerHtml) {
      area.innerHTML = spec.innerHtml;
    }
    pageEl.appendChild(area);

    const marginBottomRight = document.createElement("div");
    marginBottomRight.className = "pagedjs_margin-bottom-right hasContent";
    const marginContent = document.createElement("div");
    marginContent.className = "pagedjs_margin-content";
    marginBottomRight.appendChild(marginContent);
    pageEl.appendChild(marginBottomRight);

    pagesEl.appendChild(pageEl);
  }

  root.appendChild(pagesEl);
  return root;
}

function extractBottomRightLabels(cssText: string): Record<string, string> {
  const result: Record<string, string> = {};
  const regex =
    /#(page-\d+)\s+\.pagedjs_margin-bottom-right\s+>\s+\.pagedjs_margin-content::after\s*\{\s*content:\s*"((?:\\.|[^"\\])*)"\s*!important;\s*\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cssText)) !== null) {
    result[match[1]] = match[2];
  }
  return result;
}

function makePages(
  counts: {
    cover?: number;
    toc?: number;
    front?: number;
    main?: number;
    back?: number;
    backcover?: number;
  }
): MockPageSpec[] {
  const specs: MockPageSpec[] = [];
  let n = 1;
  const push = (classes: string[], innerHtml?: string) => {
    specs.push({ id: `page-${n++}`, classes, innerHtml });
  };
  for (let i = 0; i < (counts.cover ?? 0); i++) {
    push(["pagedjs_cover_page"], '<div class="doc-cover"></div>');
  }
  for (let i = 0; i < (counts.toc ?? 0); i++) {
    push(["pagedjs_zone-front_page"], '<div class="doc-toc"></div>');
  }
  for (let i = 0; i < (counts.front ?? 0); i++) {
    push(
      ["pagedjs_zone-front_page"],
      '<section class="doc-zone doc-zone-front" data-doc-zone="front"></section>'
    );
  }
  for (let i = 0; i < (counts.main ?? 0); i++) {
    push(
      ["pagedjs_zone-main_page"],
      '<section class="doc-zone doc-zone-main" data-doc-zone="main"></section>'
    );
  }
  for (let i = 0; i < (counts.back ?? 0); i++) {
    push(
      ["pagedjs_zone-back_page"],
      '<section class="doc-zone doc-zone-back" data-doc-zone="back"></section>'
    );
  }
  for (let i = 0; i < (counts.backcover ?? 0); i++) {
    push(["pagedjs_backcover_page"], '<div class="doc-backcover"></div>');
  }
  return specs;
}

describe("applyBodyPageNumbers zone page number overrides (#183)", () => {
  it("repro 1: cover + 1p TOC + 2p front + 3p main (restart) + 2p back (continue)", () => {
    const root = buildPagedRoot(
      makePages({ cover: 1, toc: 1, front: 2, main: 3, back: 2 })
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "continue" },
      },
    };

    const styleEl = applyBodyPageNumbers(root, 1, config);
    expect(styleEl).not.toBeNull();

    const labels = extractBottomRightLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i",
      "page-3": "ii",
      "page-4": "iii",
      "page-5": "1",
      "page-6": "2",
      "page-7": "3",
      "page-8": "4",
      "page-9": "5",
    });
    expect(labels["page-1"]).toBeUndefined();
  });

  it("repro 1 without TOC: cover + 2p front + 3p main (restart) + 2p back (continue)", () => {
    const root = buildPagedRoot(
      makePages({ cover: 1, front: 2, main: 3, back: 2 })
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "continue" },
      },
    };

    const styleEl = applyBodyPageNumbers(root, 2, config);
    expect(styleEl).not.toBeNull();

    const labels = extractBottomRightLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i",
      "page-3": "ii",
      "page-4": "1",
      "page-5": "2",
      "page-6": "3",
      "page-7": "4",
      "page-8": "5",
    });
  });

  it("repro 2: cover + 2p TOC + 2p front + 5p main (restart) + 2p back (restart)", () => {
    const root = buildPagedRoot(
      makePages({ cover: 1, toc: 2, front: 2, main: 5, back: 2 })
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "restart", start: 1 },
      },
    };

    const styleEl = applyBodyPageNumbers(root, 3, config);
    expect(styleEl).not.toBeNull();

    const labels = extractBottomRightLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i",
      "page-3": "ii",
      "page-4": "iii",
      "page-5": "iv",
      "page-6": "1",
      "page-7": "2",
      "page-8": "3",
      "page-9": "4",
      "page-10": "5",
      "page-11": "1",
      "page-12": "2",
    });
  });

  it("preserves front style none + main restart + back continue", () => {
    const root = buildPagedRoot(
      makePages({ cover: 1, toc: 1, front: 2, main: 3, back: 2 })
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "none" },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "continue" },
      },
    };

    const styleEl = applyBodyPageNumbers(root, 4, config);
    expect(styleEl).not.toBeNull();

    const labels = extractBottomRightLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-5": "1",
      "page-6": "2",
      "page-7": "3",
      "page-8": "4",
      "page-9": "5",
    });
    expect(labels["page-2"]).toBeUndefined();
    expect(labels["page-3"]).toBeUndefined();
    expect(labels["page-4"]).toBeUndefined();
  });

  it("preserves TOC-only front (no frontmatter zone) + main restart + back continue", () => {
    const root = buildPagedRoot(
      makePages({ cover: 1, toc: 2, main: 3, back: 2 })
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "continue" },
      },
    };

    const styleEl = applyBodyPageNumbers(root, 5, config);
    expect(styleEl).not.toBeNull();

    const labels = extractBottomRightLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i",
      "page-3": "ii",
      "page-4": "1",
      "page-5": "2",
      "page-6": "3",
      "page-7": "4",
      "page-8": "5",
    });
  });

  it("preserves back restart with prefix and sanitizes special characters in prefix", () => {
    const root = buildPagedRoot(
      makePages({ cover: 1, toc: 1, front: 2, main: 2, back: 2 })
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "restart", start: 1, prefix: "A-" },
      },
    };

    const styleEl = applyBodyPageNumbers(root, 6, config);
    expect(styleEl).not.toBeNull();

    const labels = extractBottomRightLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i",
      "page-3": "ii",
      "page-4": "iii",
      "page-5": "1",
      "page-6": "2",
      "page-7": "A-1",
      "page-8": "A-2",
    });

    const escapedStyleEl = applyBodyPageNumbers(root, 7, {
      zone_page_numbering: {
        back: {
          style: "decimal",
          startMode: "restart",
          start: 1,
          prefix: 'A-\n"</style>',
        },
      },
    });
    expect(escapedStyleEl).not.toBeNull();
    const cssText = escapedStyleEl!.textContent ?? "";
    expect(cssText).not.toContain("</style>");
    expect(cssText).toContain('content: "A-\\"<\\/style>1" !important;');
  });

  it("skips chapter cover and backcover pages while keeping consecutive main numbering and updating TOC links", () => {
    const specs: MockPageSpec[] = [
      { id: "page-1", classes: ["pagedjs_cover_page"], innerHtml: '<div class="doc-cover"></div>' },
      {
        id: "page-2",
        classes: ["pagedjs_zone-front_page"],
        innerHtml:
          '<div class="doc-toc"><span class="toc-page-num" data-target-id="h-ch1"></span><span class="toc-page-num" data-target-id="h-app1"></span></div>',
      },
      {
        id: "page-3",
        classes: ["pagedjs_chapter_page"],
        innerHtml: '<div class="doc-chapter-cover"></div>',
      },
      {
        id: "page-4",
        classes: ["pagedjs_zone-main_page"],
        innerHtml: '<section class="doc-zone doc-zone-main"><h1 id="h-ch1">Ch1</h1></section>',
      },
      {
        id: "page-5",
        classes: ["pagedjs_zone-back_page"],
        innerHtml: '<section class="doc-zone doc-zone-back"><h1 id="h-app1">App1</h1></section>',
      },
      {
        id: "page-6",
        classes: ["pagedjs_backcover_page"],
        innerHtml: '<div class="doc-backcover"></div>',
      },
    ];
    const root = buildPagedRoot(specs);
    const getComputedStyleSpy = vi
      .spyOn(window, "getComputedStyle")
      .mockReturnValue({
        getPropertyValue: () => "",
      } as unknown as CSSStyleDeclaration);
    const styleEl = applyBodyPageNumbers(root, 8, {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "restart", start: 1, prefix: "A-" },
      },
    });
    getComputedStyleSpy.mockRestore();

    expect(styleEl).not.toBeNull();
    const labels = extractBottomRightLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i",
      "page-4": "2",
      "page-5": "A-1",
    });
    expect(labels["page-1"]).toBeUndefined();
    expect(labels["page-3"]).toBeUndefined();
    expect(labels["page-6"]).toBeUndefined();

    const tocNums = Array.from(root.querySelectorAll(".toc-page-num")).map(
      (el) => el.textContent
    );
    expect(tocNums).toEqual(["2", "A-1"]);
  });

  it("replaces __MD_PAGE__ text tokens in zone bottom-right margin content alongside CSS ::after overrides", () => {
    const root = buildPagedRoot(
      makePages({ cover: 1, toc: 1, front: 1, main: 2, back: 1 })
    );
    root
      .querySelectorAll<HTMLElement>(".pagedjs_margin-bottom-right > .pagedjs_margin-content")
      .forEach((el) => {
        el.textContent = "__MD_PAGE__";
      });

    const styleEl = applyBodyPageNumbers(root, 9, {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "restart", start: 1, prefix: "A-" },
      },
    });
    expect(styleEl).not.toBeNull();

    const labels = extractBottomRightLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i",
      "page-3": "ii",
      "page-4": "1",
      "page-5": "2",
      "page-6": "A-1",
    });

    const texts = ["#page-2", "#page-3", "#page-4", "#page-5", "#page-6"].map(
      (sel) => root.querySelector(`${sel} .pagedjs_margin-content`)?.textContent
    );
    expect(texts).toEqual(["i", "ii", "1", "2", "A-1"]);
  });
});
