// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { applyBodyPageNumbers } from "../PagedPreviewPane";
import type { PageNumberingConfig } from "@/lib/page-numbering";

interface MockMarginSpec {
  marginClass: string;
  afterContent?: string;
  textContent?: string;
}

interface MockPageSpec {
  id: string;
  classes: string[];
  innerHtml?: string;
  margins?: MockMarginSpec[];
}

function buildPagedRoot(
  specs: MockPageSpec[],
  defaultAfterContent = '"__MD_PAGE__ / __MD_PAGES__"'
): { root: HTMLDivElement; afterContentMap: WeakMap<Element, string> } {
  const root = document.createElement("div");
  const pagesEl = document.createElement("div");
  pagesEl.className = "pagedjs_pages";
  const afterContentMap = new WeakMap<Element, string>();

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

    const margins: MockMarginSpec[] = spec.margins ?? [
      {
        marginClass: "pagedjs_margin-bottom-right",
        afterContent: defaultAfterContent,
      },
    ];

    for (const margin of margins) {
      const marginBox = document.createElement("div");
      marginBox.className = `pagedjs_margin ${margin.marginClass} hasContent`;
      const marginContent = document.createElement("div");
      marginContent.className = "pagedjs_margin-content";
      if (margin.textContent !== undefined) {
        marginContent.textContent = margin.textContent;
      }
      if (margin.afterContent !== undefined) {
        afterContentMap.set(marginContent, margin.afterContent);
      }
      marginBox.appendChild(marginContent);
      pageEl.appendChild(marginBox);
    }

    pagesEl.appendChild(pageEl);
  }

  root.appendChild(pagesEl);
  return { root, afterContentMap };
}

function withMockedAfterContent<T>(
  afterContentMap: WeakMap<Element, string>,
  fn: () => T
): T {
  const spy = vi.spyOn(window, "getComputedStyle").mockImplementation(
    (el: Element, pseudo?: string | null) =>
      ({
        getPropertyValue: (prop: string) =>
          pseudo === "::after" && prop === "content"
            ? (afterContentMap.get(el) ?? "")
            : "",
      }) as unknown as CSSStyleDeclaration
  );
  try {
    return fn();
  } finally {
    spy.mockRestore();
  }
}

function extractMarginLabels(
  cssText: string,
  marginClass = "pagedjs_margin-bottom-right"
): Record<string, string> {
  const result: Record<string, string> = {};
  const escapedClass = marginClass.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(
    `#(page-\\d+)\\s+\\.${escapedClass}\\s+>\\s+\\.pagedjs_margin-content::after\\s*\\{\\s*content:\\s*"((?:\\\\.|[^"\\\\])*)"\\s*!important;\\s*\\}`,
    "g"
  );
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cssText)) !== null) {
    result[match[1]] = match[2];
  }
  return result;
}

function makePages(counts: {
  cover?: number;
  toc?: number;
  frontmatter?: number;
  front?: number;
  main?: number;
  back?: number;
  backcover?: number;
}): MockPageSpec[] {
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
  for (let i = 0; i < (counts.frontmatter ?? 0); i++) {
    push(["pagedjs_frontmatter_page"], '<div class="doc-frontmatter"></div>');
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

describe("applyBodyPageNumbers unified zone page number rendering (#183, #191)", () => {
  it("repro 1: replaces '{page} / {pages}' for cover + 1p TOC + 2p front + 3p main (restart) + 2p back (continue)", () => {
    const { root, afterContentMap } = buildPagedRoot(
      makePages({ cover: 1, toc: 1, front: 2, main: 3, back: 2 }),
      '"__MD_PAGE__ / __MD_PAGES__"'
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "continue" },
      },
    };

    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 1, config)
    );
    expect(styleEl).not.toBeNull();

    const labels = extractMarginLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i / iii",
      "page-3": "ii / iii",
      "page-4": "iii / iii",
      "page-5": "1 / 5",
      "page-6": "2 / 5",
      "page-7": "3 / 5",
      "page-8": "4 / 5",
      "page-9": "5 / 5",
    });
    expect(labels["page-1"]).toBeUndefined();
  });

  it("repro 1 without TOC: cover + 2p front + 3p main (restart) + 2p back (continue)", () => {
    const { root, afterContentMap } = buildPagedRoot(
      makePages({ cover: 1, front: 2, main: 3, back: 2 }),
      '"__MD_PAGE__"'
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "continue" },
      },
    };

    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 2, config)
    );
    expect(styleEl).not.toBeNull();

    const labels = extractMarginLabels(styleEl!.textContent ?? "");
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

  it("repro 2: cover + 2p TOC + 2p front + 5p main (restart) + 2p back (restart) with '{page} / {pages}'", () => {
    const { root, afterContentMap } = buildPagedRoot(
      makePages({ cover: 1, toc: 2, front: 2, main: 5, back: 2 }),
      '"__MD_PAGE__ / __MD_PAGES__"'
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "restart", start: 1 },
      },
    };

    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 3, config)
    );
    expect(styleEl).not.toBeNull();

    const labels = extractMarginLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i / iv",
      "page-3": "ii / iv",
      "page-4": "iii / iv",
      "page-5": "iv / iv",
      "page-6": "1 / 5",
      "page-7": "2 / 5",
      "page-8": "3 / 5",
      "page-9": "4 / 5",
      "page-10": "5 / 5",
      "page-11": "1 / 2",
      "page-12": "2 / 2",
    });
  });

  it("preserves front style none + main restart + back continue", () => {
    const { root, afterContentMap } = buildPagedRoot(
      makePages({ cover: 1, toc: 1, front: 2, main: 3, back: 2 }),
      '"__MD_PAGE__ / __MD_PAGES__"'
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "none" },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "continue" },
      },
    };

    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 4, config)
    );
    expect(styleEl).not.toBeNull();

    const labels = extractMarginLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-5": "1 / 5",
      "page-6": "2 / 5",
      "page-7": "3 / 5",
      "page-8": "4 / 5",
      "page-9": "5 / 5",
    });
    expect(labels["page-2"]).toBeUndefined();
    expect(labels["page-3"]).toBeUndefined();
    expect(labels["page-4"]).toBeUndefined();
  });

  it("preserves TOC-only front (no frontmatter zone) + main restart + back continue", () => {
    const { root, afterContentMap } = buildPagedRoot(
      makePages({ cover: 1, toc: 2, main: 3, back: 2 }),
      '"__MD_PAGE__"'
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "continue" },
      },
    };

    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 5, config)
    );
    expect(styleEl).not.toBeNull();

    const labels = extractMarginLabels(styleEl!.textContent ?? "");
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
    const { root, afterContentMap } = buildPagedRoot(
      makePages({ cover: 1, toc: 1, front: 2, main: 2, back: 2 }),
      '"__MD_PAGE__ / __MD_PAGES__"'
    );
    const config: PageNumberingConfig = {
      zone_page_numbering: {
        front: { style: "lower-roman", startMode: "restart", start: 1 },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "decimal", startMode: "restart", start: 1, prefix: "A-" },
      },
    };

    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 6, config)
    );
    expect(styleEl).not.toBeNull();

    const labels = extractMarginLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i / iii",
      "page-3": "ii / iii",
      "page-4": "iii / iii",
      "page-5": "1 / 2",
      "page-6": "2 / 2",
      "page-7": "A-1 / A-2",
      "page-8": "A-2 / A-2",
    });

    const escapedStyleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 7, {
        zone_page_numbering: {
          back: {
            style: "decimal",
            startMode: "restart",
            start: 1,
            prefix: 'A-\n"</style>',
          },
        },
      })
    );
    expect(escapedStyleEl).not.toBeNull();
    const cssText = escapedStyleEl!.textContent ?? "";
    expect(cssText).not.toContain("</style>");
    expect(cssText).toContain(
      'content: "A-\\"<\\/style>1 / A-\\"<\\/style>2" !important;'
    );
  });

  it("supports custom footer format 'P.{page} ({pages})' across margin boxes while writing only label to TOC (#191)", () => {
    const customMargins: MockMarginSpec[] = [
      {
        marginClass: "pagedjs_margin-bottom-left",
        afterContent: '"Doc | __MD_PAGE__"',
      },
      {
        marginClass: "pagedjs_margin-bottom-right",
        afterContent: '"P.__MD_PAGE__ (__MD_PAGES__)"',
      },
    ];
    const specs: MockPageSpec[] = [
      {
        id: "page-1",
        classes: ["pagedjs_zone-front_page"],
        innerHtml:
          '<div class="doc-toc"><span class="toc-page-num" data-target-id="h-preface"></span><span class="toc-page-num" data-target-id="h-ch1"></span><span class="toc-page-num" data-target-id="h-app1"></span></div>',
        margins: customMargins,
      },
      {
        id: "page-2",
        classes: ["pagedjs_zone-front_page"],
        innerHtml:
          '<section class="doc-zone doc-zone-front"><h1 id="h-preface">Preface</h1></section>',
        margins: customMargins,
      },
      {
        id: "page-3",
        classes: ["pagedjs_zone-main_page"],
        innerHtml:
          '<section class="doc-zone doc-zone-main"><h1 id="h-ch1">Ch1</h1></section>',
        margins: customMargins,
      },
      {
        id: "page-4",
        classes: ["pagedjs_zone-main_page"],
        innerHtml: '<section class="doc-zone doc-zone-main"><p>Body 2</p></section>',
        margins: customMargins,
      },
      {
        id: "page-5",
        classes: ["pagedjs_zone-back_page"],
        innerHtml:
          '<section class="doc-zone doc-zone-back"><h1 id="h-app1">App1</h1></section>',
        margins: customMargins,
      },
      {
        id: "page-6",
        classes: ["pagedjs_zone-back_page"],
        innerHtml: '<section class="doc-zone doc-zone-back"><p>App2</p></section>',
        margins: customMargins,
      },
    ];
    const { root, afterContentMap } = buildPagedRoot(specs);
    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 10, {
        zone_page_numbering: {
          front: { style: "lower-roman", startMode: "restart", start: 1 },
          main: { style: "decimal", startMode: "restart", start: 1 },
          back: { style: "decimal", startMode: "restart", start: 1, prefix: "A-" },
        },
      })
    );
    expect(styleEl).not.toBeNull();
    const cssText = styleEl!.textContent ?? "";

    expect(extractMarginLabels(cssText, "pagedjs_margin-bottom-right")).toEqual({
      "page-1": "P.i (ii)",
      "page-2": "P.ii (ii)",
      "page-3": "P.1 (2)",
      "page-4": "P.2 (2)",
      "page-5": "P.A-1 (A-2)",
      "page-6": "P.A-2 (A-2)",
    });
    expect(extractMarginLabels(cssText, "pagedjs_margin-bottom-left")).toEqual({
      "page-1": "Doc | i",
      "page-2": "Doc | ii",
      "page-3": "Doc | 1",
      "page-4": "Doc | 2",
      "page-5": "Doc | A-1",
      "page-6": "Doc | A-2",
    });

    const tocNums = Array.from(root.querySelectorAll(".toc-page-num")).map(
      (el) => el.textContent
    );
    expect(tocNums).toEqual(["ii", "1", "A-1"]);
  });

  it("classifies .doc-frontmatter as front even inside a zoned document (#191)", () => {
    const specs: MockPageSpec[] = [
      { id: "page-1", classes: ["pagedjs_cover_page"], innerHtml: '<div class="doc-cover"></div>' },
      {
        id: "page-2",
        classes: ["pagedjs_zone-front_page"],
        innerHtml:
          '<div class="doc-toc"><span class="toc-page-num" data-target-id="h-fm"></span><span class="toc-page-num" data-target-id="h-ch1"></span></div>',
      },
      {
        id: "page-3",
        classes: ["pagedjs_frontmatter_page"],
        innerHtml: '<div class="doc-frontmatter"><h1 id="h-fm">Frontmatter</h1></div>',
      },
      {
        id: "page-4",
        classes: [],
        innerHtml: '<div class="doc-frontmatter"><p>Frontmatter DOM only</p></div>',
      },
      {
        id: "page-5",
        classes: ["pagedjs_zone-main_page"],
        innerHtml: '<section class="doc-zone doc-zone-main"><h1 id="h-ch1">Ch1</h1></section>',
      },
      {
        id: "page-6",
        classes: ["pagedjs_zone-back_page"],
        innerHtml: '<section class="doc-zone doc-zone-back"><p>Appendix</p></section>',
      },
    ];
    const { root, afterContentMap } = buildPagedRoot(
      specs,
      '"__MD_PAGE__ / __MD_PAGES__"'
    );
    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 11, {
        zone_page_numbering: {
          front: { style: "lower-roman", startMode: "restart", start: 1 },
          main: { style: "decimal", startMode: "restart", start: 1 },
          back: { style: "decimal", startMode: "continue" },
        },
      })
    );
    expect(styleEl).not.toBeNull();

    const labels = extractMarginLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i / iii",
      "page-3": "ii / iii",
      "page-4": "iii / iii",
      "page-5": "1 / 2",
      "page-6": "2 / 2",
    });

    const tocNums = Array.from(root.querySelectorAll(".toc-page-num")).map(
      (el) => el.textContent
    );
    expect(tocNums).toEqual(["ii", "1"]);
  });

  it("skips chapter cover and backcover label rendering while keeping hidden-folio counting and updating TOC links", () => {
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
    const { root, afterContentMap } = buildPagedRoot(
      specs,
      '"__MD_PAGE__ / __MD_PAGES__"'
    );
    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 8, {
        zone_page_numbering: {
          front: { style: "lower-roman", startMode: "restart", start: 1 },
          main: { style: "decimal", startMode: "restart", start: 1 },
          back: { style: "decimal", startMode: "restart", start: 1, prefix: "A-" },
        },
      })
    );

    expect(styleEl).not.toBeNull();
    const labels = extractMarginLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i / i",
      "page-4": "2 / 2",
      "page-5": "A-1 / A-1",
    });
    expect(labels["page-1"]).toBeUndefined();
    expect(labels["page-3"]).toBeUndefined();
    expect(labels["page-6"]).toBeUndefined();

    const tocNums = Array.from(root.querySelectorAll(".toc-page-num")).map(
      (el) => el.textContent
    );
    expect(tocNums).toEqual(["2", "A-1"]);
  });

  it("replaces __MD_PAGE__ and __MD_PAGES__ text tokens in zone bottom-right margin content alongside CSS ::after overrides", () => {
    const { root, afterContentMap } = buildPagedRoot(
      makePages({ cover: 1, toc: 1, front: 1, main: 2, back: 1 }),
      '"__MD_PAGE__ / __MD_PAGES__"'
    );
    root
      .querySelectorAll<HTMLElement>(".pagedjs_margin-bottom-right > .pagedjs_margin-content")
      .forEach((el) => {
        el.textContent = "__MD_PAGE__ / __MD_PAGES__";
      });

    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 9, {
        zone_page_numbering: {
          front: { style: "lower-roman", startMode: "restart", start: 1 },
          main: { style: "decimal", startMode: "restart", start: 1 },
          back: { style: "decimal", startMode: "restart", start: 1, prefix: "A-" },
        },
      })
    );
    expect(styleEl).not.toBeNull();

    const labels = extractMarginLabels(styleEl!.textContent ?? "");
    expect(labels).toEqual({
      "page-2": "i / ii",
      "page-3": "ii / ii",
      "page-4": "1 / 2",
      "page-5": "2 / 2",
      "page-6": "A-1 / A-1",
    });

    const texts = ["#page-2", "#page-3", "#page-4", "#page-5", "#page-6"].map(
      (sel) => root.querySelector(`${sel} .pagedjs_margin-content`)?.textContent
    );
    expect(texts).toEqual(["i / ii", "ii / ii", "1 / 2", "2 / 2", "A-1 / A-1"]);
  });

  it("repro #198: numbers main sequentially 1..18 in 2-zone docs (frontmatter/mainmatter only, without backmatter)", () => {
    const { root, afterContentMap } = buildPagedRoot(
      makePages({ cover: 1, toc: 1, front: 3, main: 18 }),
      '"__MD_PAGE__"'
    );
    const config: PageNumberingConfig = {
      frontmatter_page_number: "lower-roman",
      page_number_mode: "body-reset",
      body_page_start: 1,
    };

    const styleEl = withMockedAfterContent(afterContentMap, () =>
      applyBodyPageNumbers(root, 10, config)
    );
    expect(styleEl).not.toBeNull();

    const labels = extractMarginLabels(styleEl!.textContent ?? "");
    const expected: Record<string, string> = {
      "page-2": "i",
      "page-3": "ii",
      "page-4": "iii",
      "page-5": "iv",
    };
    for (let i = 1; i <= 18; i++) {
      expected[`page-${5 + i}`] = String(i);
    }

    expect(labels).toEqual(expected);
    expect(labels["page-1"]).toBeUndefined();
    expect(labels["page-6"]).toBe("1");
    expect(labels["page-7"]).toBe("2");
  });

  it("renders standalone page numbers on zone-front (TOC + frontmatter) while keeping denominator/custom footer_right on main and back (#203)", () => {
    const frontStandaloneMargin: MockMarginSpec[] = [
      {
        marginClass: "pagedjs_margin-bottom-right",
        afterContent: '"__MD_PAGE__"',
        textContent: "__MD_PAGE__",
      },
    ];
    const bodyDefaultFooterMargin: MockMarginSpec[] = [
      {
        marginClass: "pagedjs_margin-bottom-right",
        afterContent: '"__MD_PAGE__ / __MD_PAGES__"',
        textContent: "__MD_PAGE__ / __MD_PAGES__",
      },
    ];

    const specs: MockPageSpec[] = [
      {
        id: "page-1",
        classes: ["pagedjs_cover_page"],
        innerHtml: '<div class="doc-cover"></div>',
      },
      {
        id: "page-2",
        classes: ["pagedjs_zone-front_page"],
        innerHtml: '<div class="doc-toc"></div>',
        margins: frontStandaloneMargin,
      },
      {
        id: "page-3",
        classes: ["pagedjs_zone-front_page"],
        innerHtml:
          '<section class="doc-zone doc-zone-front" data-doc-zone="front"></section>',
        margins: frontStandaloneMargin,
      },
      {
        id: "page-4",
        classes: ["pagedjs_zone-main_page"],
        innerHtml:
          '<section class="doc-zone doc-zone-main" data-doc-zone="main"></section>',
        margins: bodyDefaultFooterMargin,
      },
      {
        id: "page-5",
        classes: ["pagedjs_zone-main_page"],
        innerHtml:
          '<section class="doc-zone doc-zone-main" data-doc-zone="main"></section>',
        margins: bodyDefaultFooterMargin,
      },
      {
        id: "page-6",
        classes: ["pagedjs_zone-back_page"],
        innerHtml:
          '<section class="doc-zone doc-zone-back" data-doc-zone="back"></section>',
        margins: bodyDefaultFooterMargin,
      },
      {
        id: "page-7",
        classes: ["pagedjs_zone-back_page"],
        innerHtml:
          '<section class="doc-zone doc-zone-back" data-doc-zone="back"></section>',
        margins: bodyDefaultFooterMargin,
      },
    ];

    // back 継続: front は単独 (i, ii)、main/back は分母付き (1 / 4 .. 4 / 4)
    const { root: continueRoot, afterContentMap: continueMap } =
      buildPagedRoot(specs);
    const continueStyleEl = withMockedAfterContent(continueMap, () =>
      applyBodyPageNumbers(continueRoot, 20, {
        zone_page_numbering: {
          front: { style: "lower-roman", startMode: "restart", start: 1 },
          main: { style: "decimal", startMode: "restart", start: 1 },
          back: { style: "decimal", startMode: "continue" },
        },
      })
    );
    expect(continueStyleEl).not.toBeNull();
    expect(extractMarginLabels(continueStyleEl!.textContent ?? "")).toEqual({
      "page-2": "i",
      "page-3": "ii",
      "page-4": "1 / 4",
      "page-5": "2 / 4",
      "page-6": "3 / 4",
      "page-7": "4 / 4",
    });
    expect(
      ["#page-2", "#page-3", "#page-4", "#page-5", "#page-6", "#page-7"].map(
        (sel) =>
          continueRoot.querySelector(`${sel} .pagedjs_margin-content`)
            ?.textContent
      )
    ).toEqual(["i", "ii", "1 / 4", "2 / 4", "3 / 4", "4 / 4"]);

    // カスタム footer_right + back リセット＋接頭辞: front は単独 (i, ii)、main/back はカスタム書式
    const customBodyMargin: MockMarginSpec[] = [
      {
        marginClass: "pagedjs_margin-bottom-right",
        afterContent: '"P.__MD_PAGE__ (__MD_PAGES__)"',
      },
    ];
    const customSpecs: MockPageSpec[] = specs.map((spec) =>
      spec.classes.includes("pagedjs_zone-main_page") ||
      spec.classes.includes("pagedjs_zone-back_page")
        ? { ...spec, margins: customBodyMargin }
        : spec
    );
    const { root: customRoot, afterContentMap: customMap } =
      buildPagedRoot(customSpecs);
    const customStyleEl = withMockedAfterContent(customMap, () =>
      applyBodyPageNumbers(customRoot, 21, {
        zone_page_numbering: {
          front: { style: "lower-roman", startMode: "restart", start: 1 },
          main: { style: "decimal", startMode: "restart", start: 1 },
          back: {
            style: "decimal",
            startMode: "restart",
            start: 1,
            prefix: "A-",
          },
        },
      })
    );
    expect(customStyleEl).not.toBeNull();
    expect(extractMarginLabels(customStyleEl!.textContent ?? "")).toEqual({
      "page-2": "i",
      "page-3": "ii",
      "page-4": "P.1 (2)",
      "page-5": "P.2 (2)",
      "page-6": "P.A-1 (A-2)",
      "page-7": "P.A-2 (A-2)",
    });

    // front style: "none" のときは前付けにラベル出力せず、main/back は書式どおり
    const { root: hiddenRoot, afterContentMap: hiddenMap } =
      buildPagedRoot(customSpecs);
    const hiddenStyleEl = withMockedAfterContent(hiddenMap, () =>
      applyBodyPageNumbers(hiddenRoot, 22, {
        zone_page_numbering: {
          front: { style: "none" },
          main: { style: "decimal", startMode: "restart", start: 1 },
          back: {
            style: "decimal",
            startMode: "restart",
            start: 1,
            prefix: "A-",
          },
        },
      })
    );
    expect(hiddenStyleEl).not.toBeNull();
    const hiddenLabels = extractMarginLabels(hiddenStyleEl!.textContent ?? "");
    expect(hiddenLabels).toEqual({
      "page-4": "P.1 (2)",
      "page-5": "P.2 (2)",
      "page-6": "P.A-1 (A-2)",
      "page-7": "P.A-2 (A-2)",
    });
    expect(hiddenLabels["page-2"]).toBeUndefined();
    expect(hiddenLabels["page-3"]).toBeUndefined();
  });
});
