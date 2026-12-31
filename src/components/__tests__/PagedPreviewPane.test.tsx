import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  act,
  waitFor,
} from "@testing-library/react";
import { DEFAULT_FRONTMATTER } from "@/types/document";
import { OFFSCREEN_PAGE_VISIBILITY_THRESHOLD } from "@/lib/paged-css";
import {
  BASE_PREVIEW_DEBOUNCE_MS,
  MAX_PREVIEW_DEBOUNCE_MS,
  PagedPreviewPane,
  computePreviewDebounceMs,
  needsNamedPageGridFlush,
  reclaimColumnOverflowListItems,
  type PagedPreviewPaneHandle,
} from "@/components/PagedPreviewPane";

interface MockChunker {
  stop: ReturnType<typeof vi.fn>;
  listeners: Record<string, Array<(...args: unknown[]) => unknown>>;
  on: (event: string, fn: (...args: unknown[]) => unknown) => void;
  hooks: {
    beforePageLayout: {
      fns: Array<(...args: unknown[]) => unknown>;
      register: (fn: (...args: unknown[]) => unknown) => void;
    };
    onPageLayout: {
      fns: Array<(...args: unknown[]) => unknown>;
      register: (fn: (...args: unknown[]) => unknown) => void;
    };
    renderNode: {
      fns: Array<(...args: unknown[]) => unknown>;
      register: (fn: (...args: unknown[]) => unknown) => void;
    };
    onOverflow: {
      fns: Array<(...args: unknown[]) => unknown>;
      register: (fn: (...args: unknown[]) => unknown) => void;
    };
    beforeRenderResult: {
      fns: Array<(...args: unknown[]) => unknown>;
      register: (fn: (...args: unknown[]) => unknown) => void;
    };
    afterPageLayout: {
      fns: Array<(...args: unknown[]) => unknown>;
      register: (fn: (...args: unknown[]) => unknown) => void;
    };
  };
}

interface DeferredPreview {
  content: string;
  stylesheets?: unknown;
  renderTo: HTMLElement;
  chunker: MockChunker;
  polisher: {
    styleEl: HTMLStyleElement;
    destroy: ReturnType<typeof vi.fn>;
  };
  resolve: (pages: MockPageDef[]) => void;
  reject: (err: Error) => void;
}

interface MockPageDef {
  id: string;
  headingId?: string;
  headingText?: string;
  bodyText: string;
  extraClasses?: string[];
  marginText?: string;
  tocTargets?: string[];
  tocZoneFront?: boolean;
}

const previewQueue: DeferredPreview[] = [];

function makeRect(top: number, height: number, width = 800): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    bottom: top + height,
    left: 0,
    right: width,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

function populatePagedDom(
  renderTo: HTMLElement,
  pages: MockPageDef[],
  getScrollTop: () => number
) {
  const wrapper = document.createElement("div");
  wrapper.className = "pagedjs_pages";

  pages.forEach((p, idx) => {
    const pageTop = idx * 1030;
    const pageEl = document.createElement("div");
    pageEl.className = p.extraClasses
      ? ["pagedjs_page", ...p.extraClasses].join(" ")
      : "pagedjs_page";
    pageEl.id = p.id;
    pageEl.getBoundingClientRect = () =>
      makeRect(100 + pageTop - getScrollTop(), 1000);

    const contentEl = document.createElement("div");
    contentEl.className = "pagedjs_page_content";

    if (p.headingId && p.headingText) {
      const h2 = document.createElement("h2");
      h2.id = p.headingId;
      h2.textContent = p.headingText;
      h2.getBoundingClientRect = () =>
        makeRect(100 + pageTop + 60 - getScrollTop(), 40);
      contentEl.appendChild(h2);
    }

    if (p.tocTargets) {
      const nav = document.createElement("nav");
      nav.className = "doc-toc";
      if (p.tocZoneFront) {
        nav.setAttribute("data-doc-zone", "front");
      }
      for (const targetId of p.tocTargets) {
        const span = document.createElement("span");
        span.className = "toc-page-num";
        span.setAttribute("data-target-id", targetId);
        nav.appendChild(span);
      }
      contentEl.appendChild(nav);
    }

    const para = document.createElement("p");
    para.textContent = p.bodyText;
    para.getBoundingClientRect = () =>
      makeRect(100 + pageTop + 140 - getScrollTop(), 60);
    contentEl.appendChild(para);

    pageEl.appendChild(contentEl);
    if (p.marginText !== undefined) {
      const marginBox = document.createElement("div");
      marginBox.className = "pagedjs_margin-bottom-right";
      const marginContent = document.createElement("div");
      marginContent.className = "pagedjs_margin-content";
      marginContent.textContent = p.marginText;
      marginBox.appendChild(marginContent);
      pageEl.appendChild(marginBox);
    }
    wrapper.appendChild(pageEl);
  });

  renderTo.replaceChildren(wrapper);
}

let activeScrollContainer: HTMLElement | null = null;

vi.mock("pagedjs", () => {
  function makeMockHook() {
    const fns: Array<(...args: unknown[]) => unknown> = [];
    return {
      fns,
      register: (fn: (...args: unknown[]) => unknown) => {
        fns.push(fn);
      },
    };
  }

  class MockPreviewer {
    chunker: MockChunker;
    polisher: {
      styleEl: HTMLStyleElement;
      destroy: ReturnType<typeof vi.fn>;
    };

    constructor() {
      const styleEl = document.createElement("style");
      styleEl.setAttribute("data-pagedjs-inserted-styles", "true");
      const listeners: Record<string, Array<(...args: unknown[]) => unknown>> = {};
      this.chunker = {
        stop: vi.fn(),
        listeners,
        on: (event: string, fn: (...args: unknown[]) => unknown) => {
          if (!listeners[event]) listeners[event] = [];
          listeners[event].push(fn);
        },
        hooks: {
          beforePageLayout: makeMockHook(),
          onPageLayout: makeMockHook(),
          renderNode: makeMockHook(),
          onOverflow: makeMockHook(),
          beforeRenderResult: makeMockHook(),
          afterPageLayout: makeMockHook(),
        },
      };
      this.polisher = {
        styleEl,
        destroy: vi.fn(() => {
          styleEl.remove();
        }),
      };
    }

    preview(
      content: string,
      stylesheets?: unknown,
      renderTo?: HTMLElement
    ) {
      document.head.appendChild(this.polisher.styleEl);
      return new Promise<{ total: number; size: number; pages: unknown[] }>(
        (resolve, reject) => {
          previewQueue.push({
            content,
            stylesheets,
            renderTo: renderTo!,
            chunker: this.chunker,
            polisher: this.polisher,
            resolve: (pages: MockPageDef[]) => {
              populatePagedDom(
                renderTo!,
                pages,
                () => activeScrollContainer?.scrollTop ?? 0
              );
              resolve({
                total: pages.length,
                size: pages.length,
                pages: pages.map((p, idx) => ({
                  id: p.id,
                  element: renderTo!.querySelector(`#${p.id}`),
                  page: idx + 1,
                })),
              });
            },
            reject,
          });
        }
      );
    }
  }

  return { Previewer: MockPreviewer };
});

describe("PagedPreviewPane double buffering & scroll preservation", () => {
  beforeEach(() => {
    previewQueue.length = 0;
    activeScrollContainer = null;
    document
      .querySelectorAll("style[data-pagedjs-inserted-styles]")
      .forEach((el) => el.remove());
  });

  afterEach(() => {
    cleanup();
  });

  function renderPane(props?: Partial<React.ComponentProps<typeof PagedPreviewPane>>) {
    const result = render(
      <PagedPreviewPane
        documentId="doc-1"
        markdown="# タイトル\n\n本文"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={false}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
        {...props}
      />
    );
    const scrollContainer = result.container.querySelector(
      ".print-scroll-container"
    ) as HTMLElement;
    scrollContainer.getBoundingClientRect = () => makeRect(100, 600);
    activeScrollContainer = scrollContainer;
    return { ...result, scrollContainer };
  }

  it("keeps previous preview visible during re-render and restores scroll position on commit", async () => {
    const { container, scrollContainer } = renderPane();

    await waitFor(() => expect(previewQueue.length).toBe(1));

    // 初回レンダリング完了（2ページ）
    await act(async () => {
      previewQueue[0].resolve([
        { id: "page-1", headingId: "sec-1", headingText: "第1章", bodyText: "1ページ目本文" },
        { id: "page-2", headingId: "sec-2", headingText: "第2章", bodyText: "2ページ目本文" },
      ]);
    });

    await waitFor(() => {
      expect(container.querySelectorAll(".paged-preview-canvas .pagedjs_page")).toHaveLength(2);
    });

    // 2ページ目の見出し (#sec-2, absTop = 1090) が画面上端+40pxに見える位置へスクロール
    scrollContainer.scrollTop = 1050;
    fireEvent.scroll(scrollContainer);

    const pageInput = screen.getByLabelText("表示ページ番号") as HTMLInputElement;
    expect(pageInput.value).toBe("2");

    // 手動再描画を開始
    fireEvent.click(screen.getByRole("button", { name: "再描画" }));
    await waitFor(() => expect(previewQueue.length).toBe(2));

    // 二重バッファ検証: 2回目のレンダリング中でも1回目のプレビューDOMが消えていないこと
    const visiblePagesDuringRender = container.querySelectorAll(
      ".paged-preview-canvas .pagedjs_page"
    );
    expect(visiblePagesDuringRender).toHaveLength(2);
    expect(previewQueue[0].polisher.destroy).not.toHaveBeenCalled();

    // 2回目のレンダリング完了（前方に1ページ増えて #sec-2 が3ページ目に移動）
    await act(async () => {
      previewQueue[1].resolve([
        { id: "page-1", headingId: "sec-1", headingText: "第1章", bodyText: "1ページ目本文" },
        { id: "page-2", headingId: "sec-added", headingText: "追加章", bodyText: "追加された本文" },
        { id: "page-3", headingId: "sec-2", headingText: "第2章", bodyText: "2ページ目本文" },
      ]);
    });

    await waitFor(() => {
      expect(container.querySelectorAll(".paged-preview-canvas .pagedjs_page")).toHaveLength(3);
    });

    // 旧スタイルのみ破棄され、新スタイルは残っていること
    expect(previewQueue[0].polisher.destroy).toHaveBeenCalledTimes(1);
    expect(previewQueue[1].polisher.destroy).not.toHaveBeenCalled();
    expect(document.head.contains(previewQueue[1].polisher.styleEl)).toBe(true);

    // #sec-2 (3ページ目: absTop = 2060 + 60 = 2120) が元オフセット +40px で復元 → scrollTop = 2080
    expect(scrollContainer.scrollTop).toBe(2080);
    expect(pageInput.value).toBe("3");
  });

  it("resets scroll position to page 1 when switching to a different documentId", async () => {
    const { container, rerender, scrollContainer } = renderPane({
      documentId: "doc-1",
      autoUpdate: false,
    });

    await waitFor(() => expect(previewQueue.length).toBe(1));
    await act(async () => {
      previewQueue[0].resolve([
        { id: "page-1", headingId: "sec-1", headingText: "第1章", bodyText: "文書1の1ページ目" },
        { id: "page-2", headingId: "sec-2", headingText: "第2章", bodyText: "文書1の2ページ目" },
      ]);
    });

    await waitFor(() => {
      expect(container.querySelectorAll(".paged-preview-canvas .pagedjs_page")).toHaveLength(2);
    });

    scrollContainer.scrollTop = 1050;
    fireEvent.scroll(scrollContainer);
    const pageInput = screen.getByLabelText("表示ページ番号") as HTMLInputElement;
    expect(pageInput.value).toBe("2");

    // 別ドキュメントへ切替 + 手動再描画
    rerender(
      <PagedPreviewPane
        documentId="doc-2"
        markdown="# 別ドキュメント"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={false}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "再描画" }));
    await waitFor(() => expect(previewQueue.length).toBe(2));

    await act(async () => {
      previewQueue[1].resolve([
        { id: "page-1", headingId: "sec-other-1", headingText: "別文書1", bodyText: "別文書の1ページ目" },
        { id: "page-2", headingId: "sec-other-2", headingText: "別文書2", bodyText: "別文書の2ページ目" },
      ]);
    });

    await waitFor(() => {
      expect(container.querySelector(".paged-preview-canvas")?.textContent).toContain("別文書の1ページ目");
    });
    expect(pageInput.value).toBe("1");
    expect(scrollContainer.scrollTop).toBe(0);
  });

  it("discards superseded staging render without breaking currently visible preview", async () => {
    const { container, rerender } = renderPane({
      documentId: "doc-1",
      markdown: "# 初版",
      autoUpdate: true,
    });

    await waitFor(() => expect(previewQueue.length).toBe(1));
    await act(async () => {
      previewQueue[0].resolve([
        { id: "page-1", bodyText: "初版コンテンツ" },
      ]);
    });

    await waitFor(() => {
      expect(container.querySelector(".paged-preview-canvas")?.textContent).toContain("初版コンテンツ");
    });

    // 2回目を手動起動（未完了のまま）
    fireEvent.click(screen.getByRole("button", { name: "再描画" }));
    await waitFor(() => expect(previewQueue.length).toBe(2));

    // 2回目が終わる前に、markdown更新+デバウンス代わりに autoUpdate=false 切替→手動再描画で3回目を割り込ませる
    rerender(
      <PagedPreviewPane
        documentId="doc-1"
        markdown="# 第3版"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={false}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    // 2回目がまだ進行中のタイミングで、キャンセル対象として2回目が先に解決する
    // ここでは 3回目を直接トリガーするため、isRendering 中でもデバウンス経由で割り込むケースを再現
    rerender(
      <PagedPreviewPane
        documentId="doc-1"
        markdown="# 第3版更新"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    await waitFor(() => expect(previewQueue.length).toBe(3), { timeout: 2000 });

    // 古い2回目が後から解決しても破棄され、初版表示が壊れない
    await act(async () => {
      previewQueue[1].resolve([{ id: "page-1", bodyText: "古い2回目コンテンツ" }]);
    });

    expect(previewQueue[1].polisher.destroy).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".paged-preview-canvas")?.textContent).toContain("初版コンテンツ");

    // 最新の3回目が解決して差し替わる
    await act(async () => {
      previewQueue[2].resolve([{ id: "page-1", bodyText: "最新3回目コンテンツ" }]);
    });

    await waitFor(() => {
      expect(container.querySelector(".paged-preview-canvas")?.textContent).toContain("最新3回目コンテンツ");
    });
    expect(previewQueue[0].polisher.destroy).toHaveBeenCalledTimes(1);
    expect(previewQueue[2].polisher.destroy).not.toHaveBeenCalled();
  });

  it("exposes aria-pressed states on layout/margin toggles and role=alert on render errors", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    try {
      renderPane({
        layoutMode: "spread",
        showMarginGuides: true,
      });

      const singleBtn = screen.getByRole("button", { name: /単ページ/ });
      const spreadBtn = screen.getByRole("button", { name: /見開き/ });
      const marginBtn = screen.getByRole("button", { name: /余白ガイド/ });

      expect(singleBtn.getAttribute("aria-pressed")).toBe("false");
      expect(spreadBtn.getAttribute("aria-pressed")).toBe("true");
      expect(marginBtn.getAttribute("aria-pressed")).toBe("true");

      await waitFor(() => expect(previewQueue.length).toBe(1));
      await act(async () => {
        previewQueue[0].reject(new Error("テスト組版失敗"));
      });

      const alertEl = await screen.findByRole("alert");
      expect(alertEl.textContent).toContain("テスト組版失敗");
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("uses container query classes instead of viewport xl breakpoints for preview toolbar labels (#54)", () => {
    const { container } = renderPane();

    const root = container.querySelector(".print-preview-pane");
    expect(root?.classList.contains("preview-pane-container")).toBe(true);

    const cqLabels = Array.from(container.querySelectorAll(".preview-cq-label")).map(
      (el) => el.textContent?.trim()
    );
    expect(cqLabels).toEqual(["幅に合わせる", "全体表示", "余白ガイド"]);
  });

  it("marks off-screen measure host as inert and applies tabular-nums to numeric indicators (#56)", () => {
    const { container } = renderPane();

    const measureHost = container.querySelector('div[aria-hidden="true"]');
    expect(measureHost).toBeTruthy();
    expect(measureHost?.hasAttribute("inert")).toBe(true);

    const zoomResetBtn = screen.getByTitle("100% にリセット");
    expect(zoomResetBtn.classList.contains("tabular-nums")).toBe(true);

    const pageInput = screen.getByLabelText("表示ページ番号");
    expect(pageInput.classList.contains("tabular-nums")).toBe(true);

    const totalPagesSpan = screen.getByText(/\/ \d+ ページ/);
    expect(totalPagesSpan.classList.contains("tabular-nums")).toBe(true);
  });

  it("uses paged-measure-host instead of no-print on the off-screen measure host (#337)", async () => {
    const { container } = renderPane();

    await waitFor(() => expect(previewQueue.length).toBe(1));

    const measureHost = previewQueue[0].renderTo.parentElement;
    expect(measureHost).toBeTruthy();
    expect(measureHost).toBe(container.querySelector('div[aria-hidden="true"]'));
    expect(measureHost?.classList.contains("paged-measure-host")).toBe(true);
    expect(measureHost?.classList.contains("no-print")).toBe(false);
  });

  it("routes single-file placeholder drop to onDropFileOnPlaceholder and bulk/document drop to onDropFilesOnPreview (#25)", async () => {
    const onDropFileOnPlaceholder = vi.fn();
    const onDropFilesOnPreview = vi.fn();

    const { container, scrollContainer } = renderPane({
      unresolvedAssets: [
        {
          assetKey: "asset:diagram.png",
          rawName: "diagram.png",
          displayName: "diagram.png",
          alt: "図1",
          occurrences: 1,
          source: "body",
        },
      ],
      onDropFileOnPlaceholder,
      onDropFilesOnPreview,
    });

    expect(screen.getByText(/未解決の画像が 1 件あります/)).toBeTruthy();

    await waitFor(() => expect(previewQueue.length).toBe(1));
    await act(async () => {
      previewQueue[0].resolve([{ id: "page-1", bodyText: "本文" }]);
    });

    await waitFor(() => {
      expect(
        container.querySelectorAll(".paged-preview-canvas .pagedjs_page")
      ).toHaveLength(1);
    });

    // プレビュー内にプレースホルダ要素を配置してイベント委譲を検証
    const pageContent = container.querySelector(
      ".paged-preview-canvas .pagedjs_page_content"
    )!;
    const placeholder = document.createElement("span");
    placeholder.className = "doc-asset-placeholder";
    placeholder.setAttribute("data-asset-key", "asset:diagram.png");
    pageContent.appendChild(placeholder);

    // 1件の画像をプレースホルダへ直接ドロップ → ファイル名不問で onDropFileOnPlaceholder
    const renamedFile = new File(["png"], "another-name.png", {
      type: "image/png",
    });
    fireEvent.drop(placeholder, {
      dataTransfer: { files: [renamedFile], types: ["Files"] },
    });
    expect(onDropFileOnPlaceholder).toHaveBeenCalledTimes(1);
    expect(onDropFileOnPlaceholder).toHaveBeenCalledWith(
      "asset:diagram.png",
      renamedFile
    );
    expect(onDropFilesOnPreview).not.toHaveBeenCalled();

    // 複数ファイルをプレースホルダ上へドロップ → 文書全体の一括照合へフォールバック
    const fileA = new File(["png"], "diagram.png", { type: "image/png" });
    const fileB = new File(["png"], "other.png", { type: "image/png" });
    fireEvent.drop(placeholder, {
      dataTransfer: { files: [fileA, fileB], types: ["Files"] },
    });
    expect(onDropFilesOnPreview).toHaveBeenCalledTimes(1);
    expect(onDropFilesOnPreview).toHaveBeenCalledWith([fileA, fileB]);

    // プレースホルダ外（文書全体）への1件ドロップ → onDropFilesOnPreview
    onDropFilesOnPreview.mockClear();
    fireEvent.drop(scrollContainer, {
      dataTransfer: { files: [fileA], types: ["Files"] },
    });
    expect(onDropFilesOnPreview).toHaveBeenCalledTimes(1);
    expect(onDropFilesOnPreview).toHaveBeenCalledWith([fileA]);
  });

  it("opens file picker on placeholder click and invokes onDropFileOnPlaceholder with selected file (#341)", async () => {
    const onDropFileOnPlaceholder = vi.fn();

    const { container } = renderPane({
      unresolvedAssets: [
        {
          assetKey: "asset:diagram.png",
          rawName: "diagram.png",
          displayName: "diagram.png",
          alt: "図1",
          occurrences: 1,
          source: "body",
        },
      ],
      onDropFileOnPlaceholder,
    });

    await waitFor(() => expect(previewQueue.length).toBe(1));
    await act(async () => {
      previewQueue[0].resolve([{ id: "page-1", bodyText: "本文" }]);
    });

    await waitFor(() => {
      expect(
        container.querySelectorAll(".paged-preview-canvas .pagedjs_page")
      ).toHaveLength(1);
    });

    const pageContent = container.querySelector(
      ".paged-preview-canvas .pagedjs_page_content"
    )!;
    const placeholder = document.createElement("span");
    placeholder.className = "doc-asset-placeholder";
    placeholder.setAttribute("data-asset-key", "asset:diagram.png");
    const inner = document.createElement("span");
    inner.className = "doc-asset-placeholder-inner";
    inner.textContent = "diagram.png";
    placeholder.appendChild(inner);
    pageContent.appendChild(placeholder);

    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    expect(fileInput.accept).toBe("image/*");
    expect(fileInput.getAttribute("aria-hidden")).toBe("true");
    expect(fileInput.tabIndex).toBe(-1);

    const clickSpy = vi
      .spyOn(fileInput, "click")
      .mockImplementation(() => {});

    fireEvent.click(inner);
    expect(clickSpy).toHaveBeenCalledTimes(1);

    const selectedFile = new File(["png"], "restored.png", {
      type: "image/png",
    });
    fireEvent.change(fileInput, { target: { files: [selectedFile] } });

    expect(onDropFileOnPlaceholder).toHaveBeenCalledTimes(1);
    expect(onDropFileOnPlaceholder).toHaveBeenCalledWith(
      "asset:diagram.png",
      selectedFile
    );

    // 選択後は保持していた assetKey がクリアされ、再度の change では呼ばれない
    onDropFileOnPlaceholder.mockClear();
    fireEvent.change(fileInput, { target: { files: [selectedFile] } });
    expect(onDropFileOnPlaceholder).not.toHaveBeenCalled();

    // プレースホルダ外クリックではファイル選択を起動しない
    clickSpy.mockClear();
    fireEvent.click(pageContent);
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it("does not open file picker on placeholder click when onDropFileOnPlaceholder is omitted (#341)", async () => {
    const { container } = renderPane();

    await waitFor(() => expect(previewQueue.length).toBe(1));
    await act(async () => {
      previewQueue[0].resolve([{ id: "page-1", bodyText: "本文" }]);
    });

    await waitFor(() => {
      expect(
        container.querySelectorAll(".paged-preview-canvas .pagedjs_page")
      ).toHaveLength(1);
    });

    const pageContent = container.querySelector(
      ".paged-preview-canvas .pagedjs_page_content"
    )!;
    const placeholder = document.createElement("span");
    placeholder.className = "doc-asset-placeholder";
    placeholder.setAttribute("data-asset-key", "asset:diagram.png");
    pageContent.appendChild(placeholder);

    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    const clickSpy = vi
      .spyOn(fileInput, "click")
      .mockImplementation(() => {});

    fireEvent.click(placeholder);
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it("syncs named-page columnWidth before page.layout and suppresses overflow splits on single-page cover/chapter/backcover pages (#25)", async () => {
    renderPane();
    await waitFor(() => expect(previewQueue.length).toBe(1));

    const { chunker } = previewQueue[0];
    expect(chunker.hooks.beforePageLayout.fns.length).toBeGreaterThan(0);
    expect(chunker.listeners.page?.length).toBeGreaterThan(0);
    expect(chunker.hooks.onOverflow.fns.length).toBeGreaterThan(0);

    // 1. 1ページ目で <article><section data-page="cover"> の名前付きページクラスが事前に付与されること
    const fragment = document.createDocumentFragment();
    const article = document.createElement("article");
    const cover = document.createElement("section");
    cover.setAttribute("data-page", "cover");
    article.appendChild(cover);
    fragment.appendChild(article);

    const coverPageEl = document.createElement("div");
    coverPageEl.className = "pagedjs_page";
    const coverPagebox = document.createElement("div");
    coverPagebox.className = "pagedjs_pagebox";
    const coverArea = document.createElement("div");
    coverArea.className = "pagedjs_page_content";
    coverArea.style.columnWidth = "658px";
    coverArea.getBoundingClientRect = () => makeRect(0, 1122.5, 793.7);
    coverPagebox.appendChild(coverArea);
    coverPageEl.appendChild(coverPagebox);

    const mockCoverPage = {
      name: undefined as string | undefined,
      width: 658,
      height: 956,
      element: coverPageEl,
      pagebox: coverPagebox,
      area: coverArea,
    };

    chunker.hooks.beforePageLayout.fns.forEach((fn) =>
      fn(mockCoverPage, fragment, false)
    );
    expect(mockCoverPage.name).toBe("cover");
    expect(coverPageEl.classList.contains("pagedjs_named_page")).toBe(true);
    expect(coverPageEl.classList.contains("pagedjs_cover_page")).toBe(true);

    // 2. "page" イベントで page.layout() 前に columnWidth / width / height が全幅・全高に同期されること
    chunker.listeners.page.forEach((fn) => fn(mockCoverPage));
    expect(coverArea.style.columnWidth).toBe("794px");
    expect(mockCoverPage.width).toBe(794);
    expect(mockCoverPage.height).toBe(1123);

    // 3. onOverflow は単一ページ用の cover / chapter / backcover のみ null で分割抑止し、本文・目次は通常どおり通過させること
    const fakeOverflow = {} as Range;
    const checkOverflow = (pageClasses: string) => {
      const pEl = document.createElement("div");
      pEl.className = pageClasses;
      const aEl = document.createElement("div");
      aEl.className = "pagedjs_page_content";
      pEl.appendChild(aEl);
      const results = chunker.hooks.onOverflow.fns.map((fn) =>
        fn(fakeOverflow, document.createElement("div"), makeRect(0, 956, 658), {
          element: aEl,
        })
      );
      return results.find((r) => typeof r !== "undefined");
    };

    expect(
      checkOverflow("pagedjs_page pagedjs_named_page pagedjs_backcover_page")
    ).toBeNull();
    expect(
      checkOverflow("pagedjs_page pagedjs_named_page pagedjs_cover_page")
    ).toBeNull();
    expect(
      checkOverflow("pagedjs_page pagedjs_named_page pagedjs_chapter_page")
    ).toBeNull();
    expect(
      checkOverflow("pagedjs_page pagedjs_named_page pagedjs_toc_page")
    ).toBeUndefined();
    expect(checkOverflow("pagedjs_page")).toBeUndefined();
  });

  it("exposes isUpToDate and renderNow via ref to join in-flight renders and flush stale updates before printing (#61)", async () => {
    const handleRef = React.createRef<PagedPreviewPaneHandle>();
    const { container, rerender } = renderPane({
      ref: handleRef,
      documentId: "doc-1",
      markdown: "# 初版",
      autoUpdate: false,
    });

    await waitFor(() => expect(previewQueue.length).toBe(1));

    // 初回描画中は isUpToDate() === false、renderNow() は重複描画を起こさず進行中Promiseに合流する
    expect(handleRef.current?.isUpToDate()).toBe(false);
    const joinedPromise = handleRef.current!.renderNow();
    expect(previewQueue.length).toBe(1);

    await act(async () => {
      previewQueue[0].resolve([{ id: "page-1", bodyText: "初版本文" }]);
    });

    await expect(joinedPromise).resolves.toEqual({ ok: true });
    expect(handleRef.current?.isUpToDate()).toBe(true);

    // 最新状態での renderNow() は新規レンダリングを起こさず即時成功する
    await expect(handleRef.current!.renderNow()).resolves.toEqual({ ok: true });
    expect(previewQueue.length).toBe(1);

    // autoUpdate=false のまま本文変更 → isUpToDate() === false になり、renderNow() で即時描画される
    rerender(
      <PagedPreviewPane
        ref={handleRef}
        documentId="doc-1"
        markdown="# 更新後の本文"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={false}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    expect(handleRef.current?.isUpToDate()).toBe(false);
    const flushPromise = handleRef.current!.renderNow();
    await waitFor(() => expect(previewQueue.length).toBe(2));

    await act(async () => {
      previewQueue[1].resolve([{ id: "page-1", bodyText: "更新後の本文" }]);
    });

    await expect(flushPromise).resolves.toEqual({ ok: true });
    expect(handleRef.current?.isUpToDate()).toBe(true);
    expect(container.querySelector(".paged-preview-canvas")?.textContent).toContain(
      "更新後の本文"
    );
  });

  it("suspends background renders while popped out, still allows explicit renderNow(), and flushes stale edits on resume (#64)", async () => {
    const handleRef = React.createRef<PagedPreviewPaneHandle>();
    const { container, rerender } = renderPane({
      ref: handleRef,
      documentId: "doc-1",
      markdown: "# 初期",
      autoUpdate: true,
      suspendAutoRender: true,
      headerRightExtra: <button type="button">別ウィンドウ</button>,
    });

    // headerRightExtra スロットが表示され、suspendAutoRender 中は自動描画が走らないこと
    expect(screen.getByRole("button", { name: "別ウィンドウ" })).toBeTruthy();
    expect(previewQueue.length).toBe(0);

    // 明示的な renderNow()（親ウィンドウからの印刷時）は suspend 中でも実行できること
    const printRenderPromise = handleRef.current!.renderNow();
    await waitFor(() => expect(previewQueue.length).toBe(1));
    await act(async () => {
      previewQueue[0].resolve([{ id: "page-1", bodyText: "初期印刷用" }]);
    });
    await expect(printRenderPromise).resolves.toEqual({ ok: true });

    // suspend 中に本文変更しても自動描画は走らない
    rerender(
      <PagedPreviewPane
        ref={handleRef}
        documentId="doc-1"
        markdown="# 別ウィンドウ編集中に更新"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
        suspendAutoRender={true}
      />
    );
    expect(previewQueue.length).toBe(1);

    // suspend 解除（メイン画面へ復帰）すると最新本文が即時再描画されること
    rerender(
      <PagedPreviewPane
        ref={handleRef}
        documentId="doc-1"
        markdown="# 別ウィンドウ編集中に更新"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={false}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
        suspendAutoRender={false}
      />
    );
    await waitFor(() => expect(previewQueue.length).toBe(2));
    await act(async () => {
      previewQueue[1].resolve([
        { id: "page-1", bodyText: "別ウィンドウ編集中に更新" },
      ]);
    });
    await waitFor(() => {
      expect(container.querySelector(".paged-preview-canvas")?.textContent).toContain(
        "別ウィンドウ編集中に更新"
      );
    });
  });

  it("restores source table colgroup onto page-split tables via renderNode hook without duplicating or leaking data-ref (#86)", async () => {
    renderPane();
    await waitFor(() => expect(previewQueue.length).toBe(1));

    const { chunker } = previewQueue[0];
    expect(chunker.hooks.renderNode.fns.length).toBeGreaterThan(0);

    // 元ソース DOM のテーブル（<colgroup> + <col> に Paged.js 付与の data-ref がある想定）
    const sourceFrag = document.createDocumentFragment();
    const sourceTable = document.createElement("table");
    sourceTable.className = "doc-table-fixed-cols";
    sourceTable.setAttribute("data-ref", "table-ref-1");

    const sourceColgroup = document.createElement("colgroup");
    sourceColgroup.setAttribute("data-ref", "colgroup-ref-1");
    for (const [idx, width] of ["15%", "30%", "55%"].entries()) {
      const col = document.createElement("col");
      col.setAttribute("data-ref", `col-ref-${idx + 1}`);
      col.style.width = width;
      sourceColgroup.appendChild(col);
    }
    sourceTable.appendChild(sourceColgroup);

    const sourceTbody = document.createElement("tbody");
    const sourceRow2 = document.createElement("tr");
    const sourceCell = document.createElement("td");
    const sourceText = document.createTextNode("改ページ後の行");
    sourceCell.appendChild(sourceText);
    sourceRow2.appendChild(sourceCell);
    sourceTbody.appendChild(sourceRow2);
    sourceTable.appendChild(sourceTbody);
    sourceFrag.appendChild(sourceTable);

    // 2ページ目に rebuildAncestors で浅くクローンされた分割テーブル（colgroup 欠落）
    const splitTable = document.createElement("table");
    splitTable.className = "doc-table-fixed-cols";
    splitTable.setAttribute("data-split-from", "table-ref-1");
    const splitTbody = document.createElement("tbody");
    splitTbody.setAttribute("data-split-from", "tbody-ref-1");
    const splitRow2 = document.createElement("tr");
    const splitCell = document.createElement("td");
    const splitText = document.createTextNode("改ページ後の行");
    splitCell.appendChild(splitText);
    splitRow2.appendChild(splitCell);
    splitTbody.appendChild(splitRow2);
    splitTable.appendChild(splitTbody);

    // 1. テキストノード起点の renderNode でも先頭に <colgroup> が復元され、data-ref が除去されること
    chunker.hooks.renderNode.fns.forEach((fn) => fn(splitText, sourceText, {}));

    const firstChild = splitTable.firstElementChild;
    expect(firstChild?.tagName).toBe("COLGROUP");
    expect(firstChild?.hasAttribute("data-ref")).toBe(false);
    const cols = Array.from(firstChild?.querySelectorAll("col") ?? []);
    expect(cols.map((c) => (c as HTMLElement).style.width)).toEqual([
      "15%",
      "30%",
      "55%",
    ]);
    expect(cols.every((c) => !c.hasAttribute("data-ref"))).toBe(true);

    // 2. 同じ分割テーブルの後続ノードで renderNode が再発火しても <colgroup> が重複挿入されないこと
    chunker.hooks.renderNode.fns.forEach((fn) => fn(splitRow2, sourceRow2, {}));
    expect(splitTable.querySelectorAll(":scope > colgroup").length).toBe(1);

    // 3. 分割されていない通常テーブルには干渉しないこと
    const unsplitTable = document.createElement("table");
    const unsplitTbody = document.createElement("tbody");
    const unsplitRow = document.createElement("tr");
    unsplitTbody.appendChild(unsplitRow);
    unsplitTable.appendChild(unsplitTbody);
    chunker.hooks.renderNode.fns.forEach((fn) => fn(unsplitRow, sourceRow2, {}));
    expect(unsplitTable.querySelector("colgroup")).toBeNull();
  });

  it("captures rendered column widths of default auto-layout tables on page break and applies them to continuation pages (#95)", async () => {
    renderPane();
    await waitFor(() => expect(previewQueue.length).toBe(1));

    const { chunker } = previewQueue[0];
    expect(chunker.hooks.afterPageLayout.fns.length).toBeGreaterThan(0);

    // 元ソース DOM のデフォルトテーブル（<colgroup> なし）
    const sourceFrag = document.createDocumentFragment();
    const sourceTable = document.createElement("table");
    sourceTable.setAttribute("data-ref", "auto-table-1");
    const sourceTbody = document.createElement("tbody");
    const sourceRow2 = document.createElement("tr");
    const sourceRow2Cell = document.createElement("td");
    sourceRow2Cell.textContent = "2ページ目先頭行";
    sourceRow2.appendChild(sourceRow2Cell);
    const sourceRow3 = document.createElement("tr");
    const sourceRow3Cell = document.createElement("td");
    sourceRow3Cell.textContent = "3ページ目先頭行";
    sourceRow3.appendChild(sourceRow3Cell);
    sourceTbody.appendChild(sourceRow2);
    sourceTbody.appendChild(sourceRow3);
    sourceTable.appendChild(sourceTbody);
    sourceFrag.appendChild(sourceTable);

    // 1ページ目で描画確定したテーブル（thead の列幅が 120px, 180px, 300px -> 20%, 30%, 50%）
    const page1El = document.createElement("div");
    page1El.className = "pagedjs_page";
    const page1Table = document.createElement("table");
    page1Table.setAttribute("data-ref", "auto-table-1");
    const page1Thead = document.createElement("thead");
    const page1HeaderRow = document.createElement("tr");
    for (const widthPx of [120, 180, 300]) {
      const th = document.createElement("th");
      th.getBoundingClientRect = () => makeRect(0, 32, widthPx);
      page1HeaderRow.appendChild(th);
    }
    page1Thead.appendChild(page1HeaderRow);
    page1Table.appendChild(page1Thead);
    page1El.appendChild(page1Table);

    // 1. 1ページ目確定時の afterPageLayout で列幅比率をキャプチャ
    chunker.hooks.afterPageLayout.fns.forEach((fn) =>
      fn(page1El, { element: page1El }, { node: sourceRow2 })
    );

    // 2. 2ページ目の分割テーブルに renderNode で <colgroup> + fixed レイアウトが引き継がれること
    const page2El = document.createElement("div");
    page2El.className = "pagedjs_page";
    const page2Table = document.createElement("table");
    page2Table.setAttribute("data-ref", "auto-table-1");
    page2Table.setAttribute("data-split-from", "auto-table-1");
    const page2Tbody = document.createElement("tbody");
    const page2Row = document.createElement("tr");
    for (const widthPx of [200, 200, 200]) {
      const td = document.createElement("td");
      td.getBoundingClientRect = () => makeRect(0, 32, widthPx);
      page2Row.appendChild(td);
    }
    page2Tbody.appendChild(page2Row);
    page2Table.appendChild(page2Tbody);
    page2El.appendChild(page2Table);

    chunker.hooks.renderNode.fns.forEach((fn) =>
      fn(page2Row, sourceRow2, {})
    );

    const page2Colgroup = page2Table.firstElementChild;
    expect(page2Colgroup?.tagName).toBe("COLGROUP");
    const page2Cols = Array.from(page2Colgroup?.querySelectorAll("col") ?? []);
    expect(page2Cols.map((c) => (c as HTMLElement).style.width)).toEqual([
      "20%",
      "30%",
      "50%",
    ]);
    expect(page2Table.classList.contains("doc-table-fixed-cols")).toBe(true);
    expect(page2Table.style.tableLayout).toBe("fixed");

    // 3. 2ページ目から3ページ目へさらに分割されても、1ページ目の比率が上書きされずに引き継がれること
    chunker.hooks.afterPageLayout.fns.forEach((fn) =>
      fn(page2El, { element: page2El }, { node: sourceRow3 })
    );

    const page3Table = document.createElement("table");
    page3Table.setAttribute("data-ref", "auto-table-1");
    page3Table.setAttribute("data-split-from", "auto-table-1");
    const page3Tbody = document.createElement("tbody");
    const page3Row = document.createElement("tr");
    page3Tbody.appendChild(page3Row);
    page3Table.appendChild(page3Tbody);

    chunker.hooks.renderNode.fns.forEach((fn) =>
      fn(page3Row, sourceRow3, {})
    );

    const page3Cols = Array.from(
      page3Table.firstElementChild?.querySelectorAll("col") ?? []
    );
    expect(page3Cols.map((c) => (c as HTMLElement).style.width)).toEqual([
      "20%",
      "30%",
      "50%",
    ]);
    expect(page3Table.classList.contains("doc-table-fixed-cols")).toBe(true);

    // 4. 1ページ目に行が残らなかった空テーブルの場合はスキップし、2ページ目に不正な colgroup を作らないこと
    const emptySourceTable = document.createElement("table");
    emptySourceTable.setAttribute("data-ref", "empty-table-1");
    const emptySourceRow = document.createElement("tr");
    emptySourceTable.appendChild(emptySourceRow);
    const emptyPageEl = document.createElement("div");
    const emptyRenderedTable = document.createElement("table");
    emptyRenderedTable.setAttribute("data-ref", "empty-table-1");
    emptyPageEl.appendChild(emptyRenderedTable);

    chunker.hooks.afterPageLayout.fns.forEach((fn) =>
      fn(emptyPageEl, { element: emptyPageEl }, { node: emptySourceRow })
    );

    const emptySplitTable = document.createElement("table");
    emptySplitTable.setAttribute("data-split-from", "empty-table-1");
    const emptySplitRow = document.createElement("tr");
    emptySplitTable.appendChild(emptySplitRow);
    chunker.hooks.renderNode.fns.forEach((fn) =>
      fn(emptySplitRow, emptySourceRow, {})
    );
    expect(emptySplitTable.querySelector("colgroup")).toBeNull();
  });

  it("propagates frontmatter zone_page_numbering to preview CSS and computed zone page numbers (#161)", async () => {
    const md = [
      "---",
      'title: "Zone Numbering Test"',
      "cover: false",
      "toc: false",
      "back_cover: false",
      "zone_page_numbering:",
      "  front:",
      '    style: "decimal"',
      '    prefix: "F-"',
      "  back:",
      '    style: "decimal"',
      '    startMode: "restart"',
      '    prefix: "A-"',
      "---",
      "",
      "# Preface",
      "",
      "<!-- mainmatter -->",
      "# Body",
      "",
      "<!-- backmatter -->",
      "# Appendix",
    ].join("\n");

    const { container } = render(
      <PagedPreviewPane
        documentId="doc-zone-1"
        markdown={md}
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          cover: false,
          toc: false,
          back_cover: false,
          zone_page_numbering: {
            front: { style: "decimal", prefix: "F-" },
            back: { style: "decimal", startMode: "restart", prefix: "A-" },
          },
        }}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    await waitFor(() => expect(previewQueue.length).toBe(1));
    const current = previewQueue[0];
    const cssEntry = (current.stylesheets as Array<Record<string, string>>)[0][
      "paged-media.css"
    ];
    expect(cssEntry).toContain(
      '@page zone-front {\n      @bottom-right {\n        content: "__MD_PAGE__";\n      }\n    }'
    );
    expect(cssEntry).toContain("@page zone-main {\n    }");
    expect(cssEntry).toContain("@page zone-back {\n    }");
    expect(cssEntry).toContain(".doc-zone-back {\n      page: zone-back;\n    }");
    expect(cssEntry).not.toContain("counter(page");
    expect(cssEntry).not.toContain("counter-reset: page");

    await act(async () => {
      current.resolve([
        {
          id: "page-front-1",
          bodyText: "Preface",
          extraClasses: ["pagedjs_zone-front_page"],
          marginText: "__MD_PAGE__",
        },
        {
          id: "page-main-1",
          bodyText: "Body",
          extraClasses: ["pagedjs_zone-main_page"],
          marginText: "__MD_PAGE__",
        },
        {
          id: "page-back-1",
          bodyText: "Appendix",
          extraClasses: ["pagedjs_zone-back_page"],
          marginText: "__MD_PAGE__",
        },
      ]);
    });

    await waitFor(() => {
      const marginTexts = Array.from(
        container.querySelectorAll("#page-front-1 .pagedjs_margin-content, #page-main-1 .pagedjs_margin-content, #page-back-1 .pagedjs_margin-content")
      ).map((el) => el.textContent);
      expect(marginTexts).toEqual(["F-1", "1", "A-1"]);
    });
  });

  it("includes TOC in front zone roman numbering and resolves cross-zone TOC page references (#162)", async () => {
    const md = [
      "---",
      'title: "Zone TOC Test"',
      "cover: true",
      "toc: true",
      "back_cover: true",
      "zone_page_numbering:",
      "  back:",
      '    style: "decimal"',
      '    startMode: "restart"',
      '    prefix: "A-"',
      "---",
      "",
      "# Preface",
      "",
      "<!-- mainmatter -->",
      "# Chapter 1",
      "",
      "# Chapter 2",
      "",
      "<!-- backmatter -->",
      "# Appendix A",
    ].join("\n");

    const { container } = render(
      <PagedPreviewPane
        documentId="doc-zone-toc-1"
        markdown={md}
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          cover: true,
          toc: true,
          back_cover: true,
          zone_page_numbering: {
            back: { style: "decimal", startMode: "restart", prefix: "A-" },
          },
        }}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    await waitFor(() => expect(previewQueue.length).toBe(1));
    const current = previewQueue[0];
    expect(current.content).toContain('<nav class="doc-toc" data-doc-zone="front"');
    const cssEntry = (current.stylesheets as Array<Record<string, string>>)[0][
      "paged-media.css"
    ];
    expect(cssEntry).toContain(".doc-toc {\n      page: zone-front;\n    }");
    expect(cssEntry).not.toContain("counter-reset: page");
    expect(cssEntry).toContain(".doc-zone-front {\n      page: zone-front;\n    }");

    await act(async () => {
      current.resolve([
        {
          id: "page-cover",
          bodyText: "Cover",
          extraClasses: ["pagedjs_cover_page"],
        },
        {
          id: "page-toc-1",
          bodyText: "TOC p1",
          extraClasses: ["pagedjs_zone-front_page"],
          marginText: "__MD_PAGE__",
          tocTargets: ["preface", "ch-1"],
          tocZoneFront: true,
        },
        {
          id: "page-toc-2",
          bodyText: "TOC p2",
          extraClasses: ["pagedjs_zone-front_page"],
          marginText: "__MD_PAGE__",
          tocTargets: ["ch-2", "appendix-a"],
          tocZoneFront: true,
        },
        {
          id: "page-front-1",
          headingId: "preface",
          headingText: "Preface",
          bodyText: "Preface body",
          extraClasses: ["pagedjs_zone-front_page"],
          marginText: "__MD_PAGE__",
        },
        {
          id: "page-main-1",
          headingId: "ch-1",
          headingText: "Chapter 1",
          bodyText: "Body 1",
          extraClasses: ["pagedjs_zone-main_page"],
          marginText: "__MD_PAGE__",
        },
        {
          id: "page-main-2",
          headingId: "ch-2",
          headingText: "Chapter 2",
          bodyText: "Body 2",
          extraClasses: ["pagedjs_zone-main_page"],
          marginText: "__MD_PAGE__",
        },
        {
          id: "page-back-1",
          headingId: "appendix-a",
          headingText: "Appendix A",
          bodyText: "Appendix body",
          extraClasses: ["pagedjs_zone-back_page"],
          marginText: "__MD_PAGE__",
        },
        {
          id: "page-backcover",
          bodyText: "Back Cover",
          extraClasses: ["pagedjs_backcover_page"],
        },
      ]);
    });

    await waitFor(() => {
      const marginTexts = Array.from(
        container.querySelectorAll(
          "#page-toc-1 .pagedjs_margin-content, #page-toc-2 .pagedjs_margin-content, #page-front-1 .pagedjs_margin-content, #page-main-1 .pagedjs_margin-content, #page-main-2 .pagedjs_margin-content, #page-back-1 .pagedjs_margin-content"
        )
      ).map((el) => el.textContent);
      expect(marginTexts).toEqual(["i", "ii", "iii", "1", "2", "A-1"]);

      const tocPageNums = Array.from(
        container.querySelectorAll<HTMLElement>(".toc-page-num[data-target-id]")
      ).map((el) => [el.getAttribute("data-target-id"), el.textContent]);
      expect(tocPageNums).toEqual([
        ["preface", "iii"],
        ["ch-1", "1"],
        ["ch-2", "2"],
        ["appendix-a", "A-1"],
      ]);
    });
  });

  it("handles TOC in front zone with style='none' and keeps non-zone TOC behavior unchanged (#162)", async () => {
    const zoneMd = [
      "---",
      'title: "Hidden Front Number"',
      "cover: false",
      "toc: true",
      "back_cover: false",
      "zone_page_numbering:",
      "  front:",
      '    style: "none"',
      "---",
      "",
      "# Preface",
      "",
      "<!-- mainmatter -->",
      "# Chapter 1",
    ].join("\n");

    const { container, unmount } = render(
      <PagedPreviewPane
        documentId="doc-zone-none"
        markdown={zoneMd}
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          cover: false,
          toc: true,
          back_cover: false,
          zone_page_numbering: { front: { style: "none" } },
        }}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    await waitFor(() => expect(previewQueue.length).toBe(1));
    await act(async () => {
      previewQueue[0].resolve([
        {
          id: "page-toc",
          bodyText: "TOC",
          extraClasses: ["pagedjs_zone-front_page"],
          tocTargets: ["preface", "ch-1"],
          tocZoneFront: true,
        },
        {
          id: "page-front",
          headingId: "preface",
          headingText: "Preface",
          bodyText: "Preface",
          extraClasses: ["pagedjs_zone-front_page"],
        },
        {
          id: "page-main",
          headingId: "ch-1",
          headingText: "Chapter 1",
          bodyText: "Body",
          extraClasses: ["pagedjs_zone-main_page"],
        },
      ]);
    });

    await waitFor(() => {
      const tocPageNums = Array.from(
        container.querySelectorAll<HTMLElement>(".toc-page-num[data-target-id]")
      ).map((el) => [el.getAttribute("data-target-id"), el.textContent]);
      expect(tocPageNums).toEqual([
        ["preface", ""],
        ["ch-1", "1"],
      ]);
    });

    unmount();

    // Non-zone document keeps legacy TOC and body numbering unchanged
    const legacyMd = [
      "---",
      'title: "Legacy Doc"',
      "cover: true",
      "toc: true",
      "back_cover: false",
      'frontmatter_page_number: "none"',
      "---",
      "",
      "# Section 1",
    ].join("\n");

    const legacy = render(
      <PagedPreviewPane
        documentId="doc-legacy-toc"
        markdown={legacyMd}
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          cover: true,
          toc: true,
          back_cover: false,
          frontmatter_page_number: "none",
        }}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    await waitFor(() => expect(previewQueue.length).toBe(2));
    expect(previewQueue[1].content).not.toContain("data-doc-zone");
    const legacyCss = (previewQueue[1].stylesheets as Array<Record<string, string>>)[0][
      "paged-media.css"
    ];
    expect(legacyCss).toContain(".doc-toc {\n      page: toc;\n      break-after: page;\n    }");

    await act(async () => {
      previewQueue[1].resolve([
        { id: "leg-cover", bodyText: "Cover", extraClasses: ["pagedjs_cover_page"] },
        {
          id: "leg-toc",
          bodyText: "TOC",
          extraClasses: ["pagedjs_toc_page"],
          marginText: "__MD_PAGE__",
          tocTargets: ["sec-1"],
        },
        {
          id: "leg-body-1",
          headingId: "sec-1",
          headingText: "Section 1",
          bodyText: "Body",
          marginText: "__MD_PAGE__",
        },
      ]);
    });

    await waitFor(() => {
      expect(
        legacy.container.querySelector("#leg-toc .pagedjs_margin-content")?.textContent
      ).toBe("__MD_PAGE__");
      expect(
        legacy.container.querySelector("#leg-body-1 .pagedjs_margin-content")?.textContent
      ).toBe("1");
      expect(
        legacy.container.querySelector('.toc-page-num[data-target-id="sec-1"]')?.textContent
      ).toBe("1");
    });
  });

  it("suppresses body page placeholders in non-zone documents when main style is none (#175)", async () => {
    const md = [
      "---",
      'title: "Hidden Main Number"',
      "cover: false",
      "toc: true",
      "back_cover: false",
      "zone_page_numbering:",
      "  front:",
      '    style: "none"',
      "  main:",
      '    style: "none"',
      "---",
      "",
      "# Section 1",
    ].join("\n");

    const { container } = render(
      <PagedPreviewPane
        documentId="doc-nonzone-main-none"
        markdown={md}
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          cover: false,
          toc: true,
          back_cover: false,
          zone_page_numbering: {
            front: { style: "none" },
            main: { style: "none" },
          },
        }}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    await waitFor(() => expect(previewQueue.length).toBe(1));
    const cssEntry = (previewQueue[0].stylesheets as Array<Record<string, string>>)[0][
      "paged-media.css"
    ];
    const basePageMatch = cssEntry.match(/@page \{[\s\S]*?\n    \}/);
    expect(basePageMatch).not.toBeNull();
    expect(basePageMatch![0]).not.toContain("__MD_PAGE__");
    expect(basePageMatch![0]).not.toContain("__MD_PAGES__");
    const tocMatch = cssEntry.match(/@page toc \{[\s\S]*?\n    \}/);
    expect(tocMatch).not.toBeNull();
    expect(tocMatch![0]).toContain("@bottom-center { content: none;");

    await act(async () => {
      previewQueue[0].resolve([
        {
          id: "nz-toc",
          bodyText: "TOC",
          extraClasses: ["pagedjs_toc_page"],
          tocTargets: ["sec-1"],
        },
        {
          id: "nz-body-1",
          headingId: "sec-1",
          headingText: "Section 1",
          bodyText: "Body",
          marginText: "__MD_PAGE__ / __MD_PAGES__",
        },
      ]);
    });

    await waitFor(() => {
      expect(
        container.querySelector("#nz-body-1 .pagedjs_margin-content")?.textContent
      ).toBe("");
      expect(
        container.querySelector('.toc-page-num[data-target-id="sec-1"]')?.textContent
      ).toBe("");
    });
  });
});

describe("computePreviewDebounceMs", () => {
  it("returns base 800ms for short markdown and low render duration", () => {
    expect(computePreviewDebounceMs(0, 0)).toBe(BASE_PREVIEW_DEBOUNCE_MS);
    expect(computePreviewDebounceMs(1_000, 120)).toBe(800);
    expect(computePreviewDebounceMs(9_999, 299)).toBe(800);
  });

  it("extends debounce in steps for long markdown", () => {
    expect(computePreviewDebounceMs(10_000, 0)).toBe(1200);
    expect(computePreviewDebounceMs(24_999, 100)).toBe(1200);
    expect(computePreviewDebounceMs(25_000, 0)).toBe(1600);
    expect(computePreviewDebounceMs(50_000, 0)).toBe(2000);
  });

  it("extends debounce in steps when previous render took longer", () => {
    expect(computePreviewDebounceMs(500, 300)).toBe(1200);
    expect(computePreviewDebounceMs(500, 699)).toBe(1200);
    expect(computePreviewDebounceMs(500, 700)).toBe(1600);
    expect(computePreviewDebounceMs(500, 1200)).toBe(2000);
  });

  it("combines markdown length and render duration and never exceeds 2000ms", () => {
    expect(computePreviewDebounceMs(10_000, 300)).toBe(1600);
    expect(computePreviewDebounceMs(25_000, 700)).toBe(MAX_PREVIEW_DEBOUNCE_MS);
    expect(computePreviewDebounceMs(1_000_000, 10_000)).toBe(2000);
  });

  it("handles negative and non-finite inputs safely", () => {
    expect(computePreviewDebounceMs(-100, -50)).toBe(800);
    expect(computePreviewDebounceMs(Number.NaN, Number.NaN)).toBe(800);
    expect(
      computePreviewDebounceMs(
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY
      )
    ).toBe(800);
  });
});

describe("PagedPreviewPane dynamic debounce scheduling", () => {
  beforeEach(() => {
    previewQueue.length = 0;
    activeScrollContainer = null;
    document
      .querySelectorAll("style[data-pagedjs-inserted-styles]")
      .forEach((el) => el.remove());
  });

  afterEach(() => {
    cleanup();
  });

  it("uses 800ms for short/fast renders and extends debounce for long markdown and slow renders", async () => {
    let now = 1000;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    try {
      const baseProps: React.ComponentProps<typeof PagedPreviewPane> = {
        documentId: "doc-debounce",
        markdown: "# Short",
        frontmatter: DEFAULT_FRONTMATTER,
        assets: {},
        autoUpdate: true,
        onToggleAutoUpdate: vi.fn(),
        showMarginGuides: false,
        onToggleMarginGuides: vi.fn(),
        layoutMode: "single",
        onLayoutModeChange: vi.fn(),
      };

      const { container, rerender } = render(<PagedPreviewPane {...baseProps} />);

      await waitFor(() => expect(previewQueue.length).toBe(1));
      now += 50;
      await act(async () => {
        previewQueue[0].resolve([{ id: "db-p1", bodyText: "Short" }]);
      });
      await waitFor(() =>
        expect(container.querySelector("#db-p1")).not.toBeNull()
      );

      // 短文・低負荷時: 800ms
      setTimeoutSpy.mockClear();
      rerender(<PagedPreviewPane {...baseProps} markdown="# Short v2" />);
      const shortDelays = setTimeoutSpy.mock.calls
        .map(([, delay]) => delay)
        .filter((d): d is number => typeof d === "number" && d >= 800);
      expect(shortDelays).toContain(800);

      // 長文時 (12,000文字): 1200ms に延長
      setTimeoutSpy.mockClear();
      rerender(<PagedPreviewPane {...baseProps} markdown={"a".repeat(12_000)} />);
      const longDelays = setTimeoutSpy.mock.calls
        .map(([, delay]) => delay)
        .filter((d): d is number => typeof d === "number" && d >= 800);
      expect(longDelays).toContain(1200);

      // 超長文時 (60,000文字): 上限 2000ms
      setTimeoutSpy.mockClear();
      rerender(<PagedPreviewPane {...baseProps} markdown={"a".repeat(60_000)} />);
      const maxDelays = setTimeoutSpy.mock.calls
        .map(([, delay]) => delay)
        .filter((d): d is number => typeof d === "number" && d >= 800);
      expect(maxDelays).toContain(2000);

      // 前回組版に 800ms かかった場合: 短文でも 1600ms に延長
      const paneRef = React.createRef<PagedPreviewPaneHandle>();
      rerender(
        <PagedPreviewPane
          {...baseProps}
          ref={paneRef}
          markdown="# Slow render"
        />
      );
      act(() => {
        void paneRef.current?.renderNow();
      });
      await waitFor(() => expect(previewQueue.length).toBe(2));
      now += 800;
      await act(async () => {
        previewQueue[1].resolve([{ id: "db-p2", bodyText: "Slow" }]);
      });
      await waitFor(() =>
        expect(container.querySelector("#db-p2")).not.toBeNull()
      );

      setTimeoutSpy.mockClear();
      rerender(
        <PagedPreviewPane
          {...baseProps}
          ref={paneRef}
          markdown="# Slow render v2"
        />
      );
      const slowDelays = setTimeoutSpy.mock.calls
        .map(([, delay]) => delay)
        .filter((d): d is number => typeof d === "number" && d >= 800);
      expect(slowDelays).toContain(1600);
    } finally {
      setTimeoutSpy.mockRestore();
      perfSpy.mockRestore();
    }
  });

  it("keeps immediate rendering for suspendAutoRender resume and renderNow even on long markdown", async () => {
    const paneRef = React.createRef<PagedPreviewPaneHandle>();
    const longMarkdown = "b".repeat(25_000);
    const baseProps: React.ComponentProps<typeof PagedPreviewPane> = {
      ref: paneRef,
      documentId: "doc-immediate",
      markdown: longMarkdown,
      frontmatter: DEFAULT_FRONTMATTER,
      assets: {},
      autoUpdate: true,
      onToggleAutoUpdate: vi.fn(),
      showMarginGuides: false,
      onToggleMarginGuides: vi.fn(),
      layoutMode: "single",
      onLayoutModeChange: vi.fn(),
      suspendAutoRender: true,
    };

    const { container, rerender } = render(<PagedPreviewPane {...baseProps} />);
    expect(previewQueue.length).toBe(0);

    // suspendAutoRender 復帰時はデバウンスせず即時組版
    rerender(<PagedPreviewPane {...baseProps} suspendAutoRender={false} />);
    await waitFor(() => expect(previewQueue.length).toBe(1));
    await act(async () => {
      previewQueue[0].resolve([{ id: "imm-p1", bodyText: "Resumed" }]);
    });
    await waitFor(() =>
      expect(container.querySelector("#imm-p1")).not.toBeNull()
    );

    // renderNow() も長文更新時にデバウンスを待たず即時組版
    rerender(
      <PagedPreviewPane
        {...baseProps}
        suspendAutoRender={false}
        markdown={"c".repeat(25_000)}
      />
    );
    act(() => {
      void paneRef.current?.renderNow();
    });
    await waitFor(() => expect(previewQueue.length).toBe(2));
    await act(async () => {
      previewQueue[1].resolve([{ id: "imm-p2", bodyText: "Immediate" }]);
    });
    await waitFor(() =>
      expect(container.querySelector("#imm-p2")).not.toBeNull()
    );
  });
});

describe("PagedPreviewPane preview visibility & named-page reflow optimization (#258)", () => {
  beforeEach(() => {
    previewQueue.length = 0;
    activeScrollContainer = null;
    document
      .querySelectorAll(
        "style[data-pagedjs-inserted-styles], style[data-paged-preview-visibility]"
      )
      .forEach((el) => el.remove());
  });

  afterEach(() => {
    cleanup();
  });

  it("needsNamedPageGridFlush targets only named pages requiring grid recalculation and excludes regular/zone body pages", () => {
    const makeEl = (classes: string) => {
      const el = document.createElement("div");
      el.className = classes;
      return el;
    };

    expect(needsNamedPageGridFlush(null)).toBe(false);
    expect(needsNamedPageGridFlush(undefined)).toBe(false);
    expect(needsNamedPageGridFlush(makeEl("pagedjs_page"))).toBe(false);
    expect(
      needsNamedPageGridFlush(
        makeEl("pagedjs_page pagedjs_named_page pagedjs_zone-main_page")
      )
    ).toBe(false);
    expect(
      needsNamedPageGridFlush(
        makeEl("pagedjs_page pagedjs_named_page pagedjs_zone-front_page")
      )
    ).toBe(false);
    expect(
      needsNamedPageGridFlush(
        makeEl("pagedjs_page pagedjs_named_page pagedjs_zone-back_page")
      )
    ).toBe(false);

    expect(
      needsNamedPageGridFlush(
        makeEl("pagedjs_page pagedjs_named_page pagedjs_cover_page")
      )
    ).toBe(true);
    expect(
      needsNamedPageGridFlush(
        makeEl("pagedjs_page pagedjs_named_page pagedjs_chapter_page")
      )
    ).toBe(true);
    expect(
      needsNamedPageGridFlush(
        makeEl("pagedjs_page pagedjs_named_page pagedjs_backcover_page")
      )
    ).toBe(true);
    expect(
      needsNamedPageGridFlush(
        makeEl("pagedjs_page pagedjs_named_page pagedjs_toc_page")
      )
    ).toBe(true);
    expect(
      needsNamedPageGridFlush(
        makeEl("pagedjs_page pagedjs_named_page pagedjs_frontmatter_page")
      )
    ).toBe(true);
  });

  it("skips forced reflow (offsetHeight / getBoundingClientRect) on regular and zone-main pages while flushing cover/toc pages", async () => {
    render(
      <PagedPreviewPane
        documentId="doc-reflow-opt"
        markdown="# 本文"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    await waitFor(() => expect(previewQueue.length).toBe(1));
    const { chunker } = previewQueue[0];

    const buildMockPage = (className: string) => {
      const pageEl = document.createElement("div");
      pageEl.className = className;
      const pagebox = document.createElement("div");
      pagebox.className = "pagedjs_pagebox";
      const offsetHeightSpy = vi.fn(() => 1123);
      Object.defineProperty(pagebox, "offsetHeight", {
        get: offsetHeightSpy,
        configurable: true,
      });
      const area = document.createElement("div");
      area.className = "pagedjs_page_content";
      const rectSpy = vi.fn(() => makeRect(0, 1122.5, 793.7));
      area.getBoundingClientRect = rectSpy;
      pagebox.appendChild(area);
      pageEl.appendChild(pagebox);
      return { pageEl, pagebox, area, offsetHeightSpy, rectSpy };
    };

    // 通常本文ページと zone-main ページでは同期リフローが発生しないこと
    for (const cls of [
      "pagedjs_page",
      "pagedjs_page pagedjs_named_page pagedjs_zone-main_page",
    ]) {
      const { pageEl, pagebox, area, offsetHeightSpy, rectSpy } =
        buildMockPage(cls);
      const mockPage = { element: pageEl, pagebox, area, width: 658, height: 956 };
      const mockLayout = { element: area };

      chunker.listeners.page.forEach((fn) => fn(mockPage));
      chunker.hooks.onPageLayout.fns.forEach((fn) =>
        fn(document.createElement("div"), null, mockLayout)
      );

      expect(offsetHeightSpy).not.toHaveBeenCalled();
      expect(rectSpy).not.toHaveBeenCalled();
      expect(area.style.columnWidth).toBe("");
    }

    // 表紙・目次ページでは従来どおり強制フラッシュとメトリクス同期が実行されること
    for (const cls of [
      "pagedjs_page pagedjs_named_page pagedjs_cover_page",
      "pagedjs_page pagedjs_named_page pagedjs_toc_page",
    ]) {
      const { pageEl, pagebox, area, offsetHeightSpy, rectSpy } =
        buildMockPage(cls);
      const mockPage = { element: pageEl, pagebox, area, width: 658, height: 956 };
      const mockLayout = { element: area };

      chunker.listeners.page.forEach((fn) => fn(mockPage));
      chunker.hooks.onPageLayout.fns.forEach((fn) =>
        fn(document.createElement("div"), null, mockLayout)
      );

      expect(offsetHeightSpy).toHaveBeenCalled();
      expect(rectSpy).toHaveBeenCalled();
      expect(area.style.columnWidth).toBe("794px");
    }
  });

  it("injects screen/print content-visibility style element synchronized with page size and cleans it up on unmount", () => {
    const baseProps: React.ComponentProps<typeof PagedPreviewPane> = {
      documentId: "doc-visibility-style",
      markdown: "# Visibility",
      frontmatter: {
        ...DEFAULT_FRONTMATTER,
        page_size: "A4",
        orientation: "portrait",
      },
      assets: {},
      autoUpdate: true,
      onToggleAutoUpdate: vi.fn(),
      showMarginGuides: false,
      onToggleMarginGuides: vi.fn(),
      layoutMode: "single",
      onLayoutModeChange: vi.fn(),
    };

    const { rerender, unmount } = render(<PagedPreviewPane {...baseProps} />);

    const styleEl = document.head.querySelector(
      'style[data-paged-preview-visibility="true"]'
    );
    expect(styleEl).not.toBeNull();
    expect(styleEl!.textContent).toContain("@media screen");
    expect(styleEl!.textContent).toContain("content-visibility: auto;");
    expect(styleEl!.textContent).toContain("contain-intrinsic-size: 210mm 297mm;");
    expect(styleEl!.textContent).toContain("@media print");
    expect(styleEl!.textContent).toContain(
      "content-visibility: visible !important;"
    );
    expect(styleEl!.textContent).toContain(
      "contain-intrinsic-size: none !important;"
    );

    rerender(
      <PagedPreviewPane
        {...baseProps}
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          page_size: "B5",
          orientation: "landscape",
        }}
      />
    );

    const updatedStyleEl = document.head.querySelector(
      'style[data-paged-preview-visibility="true"]'
    );
    expect(updatedStyleEl).not.toBeNull();
    expect(updatedStyleEl!.textContent).toContain(
      "contain-intrinsic-size: 257mm 182mm;"
    );

    unmount();
    expect(
      document.head.querySelector('style[data-paged-preview-visibility="true"]')
    ).toBeNull();
  });

  it("toggles is-page-visibility-auto class on preview canvas only when rendered pages reach the long-document threshold", async () => {
    const baseProps: React.ComponentProps<typeof PagedPreviewPane> = {
      documentId: "doc-short",
      markdown: "# Short",
      frontmatter: DEFAULT_FRONTMATTER,
      assets: {},
      autoUpdate: true,
      onToggleAutoUpdate: vi.fn(),
      showMarginGuides: false,
      onToggleMarginGuides: vi.fn(),
      layoutMode: "single",
      onLayoutModeChange: vi.fn(),
    };

    const { container, rerender } = render(<PagedPreviewPane {...baseProps} />);
    await waitFor(() => expect(previewQueue.length).toBe(1));

    const shortPages: MockPageDef[] = Array.from({ length: 4 }, (_, i) => ({
      id: `page-${i + 1}`,
      bodyText: `Short page ${i + 1}`,
    }));
    await act(async () => {
      previewQueue[0].resolve(shortPages);
    });

    const canvas = container.querySelector(".paged-preview-canvas");
    expect(canvas).not.toBeNull();
    await waitFor(() =>
      expect(canvas!.querySelectorAll(".pagedjs_page").length).toBe(4)
    );
    expect(canvas!.classList.contains("is-page-visibility-auto")).toBe(false);

    rerender(
      <PagedPreviewPane
        {...baseProps}
        documentId="doc-long"
        markdown="# Long"
      />
    );
    await waitFor(() => expect(previewQueue.length).toBe(2));

    const longPages: MockPageDef[] = Array.from(
      { length: OFFSCREEN_PAGE_VISIBILITY_THRESHOLD },
      (_, i) => ({
        id: `page-${i + 1}`,
        bodyText: `Long page ${i + 1}`,
      })
    );
    await act(async () => {
      previewQueue[1].resolve(longPages);
    });

    await waitFor(() =>
      expect(canvas!.querySelectorAll(".pagedjs_page").length).toBe(
        OFFSCREEN_PAGE_VISIBILITY_THRESHOLD
      )
    );
    expect(canvas!.classList.contains("is-page-visibility-auto")).toBe(true);
  });
});

describe("reclaimColumnOverflowListItems & beforeRenderResult list overflow recovery (#327)", () => {
  beforeEach(() => {
    previewQueue.length = 0;
    activeScrollContainer = null;
    document
      .querySelectorAll("style[data-pagedjs-inserted-styles]")
      .forEach((el) => el.remove());
  });

  afterEach(() => {
    cleanup();
  });

  function makeBoxRect(
    left: number,
    top: number,
    width: number,
    height: number
  ): DOMRect {
    return {
      x: left,
      y: top,
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      toJSON: () => ({}),
    } as DOMRect;
  }

  function buildSourceListDoc() {
    const frag = document.createDocumentFragment();
    const article = document.createElement("article");
    article.setAttribute("data-ref", "art-1");
    const main = document.createElement("main");
    main.className = "doc-body";
    main.setAttribute("data-ref", "main-1");
    const para = document.createElement("p");
    para.setAttribute("data-ref", "p-1");
    para.textContent = "123456789 ".repeat(10);
    const ol = document.createElement("ol");
    ol.setAttribute("data-ref", "ol-1");

    const sourceItems = [
      "ドキュメント設定の説明",
      "変更内容はエディタ先頭の YAML フロントマターにも自動で反映",
      "テスト",
    ].map((text, idx) => {
      const li = document.createElement("li");
      li.setAttribute("data-ref", `li-${idx + 1}`);
      li.setAttribute("data-item-num", String(idx + 1));
      li.textContent = text;
      ol.appendChild(li);
      return li;
    });

    const callout = document.createElement("div");
    callout.className = "callout";
    callout.setAttribute("data-ref", "callout-1");
    callout.textContent = "NOTE";

    main.append(para, ol, callout);
    article.appendChild(main);
    frag.appendChild(article);

    return { frag, article, main, para, ol, sourceItems, callout };
  }

  it("reclaims a mid-list <li> pushed into right column overflow and rewinds breakToken via beforeRenderResult hook before Chunker token registration (140-rep case)", async () => {
    render(
      <PagedPreviewPane
        documentId="doc-li-overflow-140"
        markdown="# 本文"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    await waitFor(() => expect(previewQueue.length).toBe(1));
    const { chunker } = previewQueue[0];

    const { article: sourceArticle, sourceItems } = buildSourceListDoc();

    const pageEl = document.createElement("div");
    pageEl.className = "pagedjs_page";
    const area = document.createElement("div");
    area.className = "pagedjs_page_content";
    area.getBoundingClientRect = () => makeBoxRect(600, -150, 618, 899);

    const wrapper = document.createElement("div");
    const article = document.createElement("article");
    article.setAttribute("data-ref", "art-1");
    article.setAttribute("data-split-to", "art-1");
    const main = document.createElement("main");
    main.setAttribute("data-ref", "main-1");
    main.setAttribute("data-split-to", "main-1");
    const ol = document.createElement("ol");
    ol.setAttribute("data-ref", "ol-1");
    ol.setAttribute("start", "1");
    ol.setAttribute("data-split-to", "ol-1");
    ol.setAttribute("data-split-original", "true");

    const li1 = document.createElement("li");
    li1.setAttribute("data-ref", "li-1");
    li1.setAttribute("data-item-num", "1");
    li1.textContent = "ドキュメント設定の説明";
    li1.getBoundingClientRect = () => makeBoxRect(625, 680, 593, 24);

    // 2項目目が次カラム（可視領域右端 1218 より右外 2311）へ押し出された状態を再現
    const li2 = document.createElement("li");
    li2.setAttribute("data-ref", "li-2");
    li2.setAttribute("data-item-num", "2");
    li2.textContent = "変更内容はエディタ先頭の YAML フロントマターにも自動で反映";
    li2.getBoundingClientRect = () => makeBoxRect(2311, -150, 593, 43);

    ol.append(li1, li2);
    main.appendChild(ol);
    article.appendChild(main);
    wrapper.appendChild(article);
    area.appendChild(wrapper);
    pageEl.appendChild(area);

    const layoutObj = { element: area };
    const startToken = { node: sourceArticle as Node, offset: 0 };
    const breakToken = { node: sourceItems[2] as Node, offset: 0 };

    chunker.hooks.onPageLayout.fns.forEach((fn) =>
      fn(wrapper, startToken, layoutObj)
    );
    chunker.hooks.beforeRenderResult.fns.forEach((fn) =>
      fn(breakToken, wrapper, layoutObj)
    );

    expect(Array.from(ol.children)).toEqual([li1]);
    expect(ol.getAttribute("data-split-to")).toBe("ol-1");
    expect(breakToken.node).toBe(sourceItems[1]);
    expect(breakToken.offset).toBe(0);
  });

  it("rewinds breakToken before Chunker tokens registration so a following chapter/backcover forced break or full-page <li> never triggers Layout repeated (#327)", async () => {
    render(
      <PagedPreviewPane
        documentId="doc-li-forced-break-no-loop"
        markdown="# 本文"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    await waitFor(() => expect(previewQueue.length).toBe(1));
    const { chunker } = previewQueue[0];

    const { article: sourceArticle, sourceItems } = buildSourceListDoc();
    const backcover = document.createElement("section");
    backcover.className = "doc-backcover";
    backcover.setAttribute("data-ref", "backcover-1");
    sourceArticle.appendChild(backcover);

    const serializeToken = (token: { node: Node; offset: number }) => {
      const el =
        token.node instanceof Element ? token.node : token.node.parentElement;
      const index = token.node.parentElement
        ? Array.from(token.node.parentElement.childNodes).indexOf(
            token.node as ChildNode
          )
        : 0;
      return JSON.stringify({
        node: el?.getAttribute("data-ref"),
        index,
        offset: token.offset,
      });
    };

    // Page 1: li3 が右カラムへ溢れた状態で直後の強制改ページ要素 (backcover) の breakToken が生成される
    const page1El = document.createElement("div");
    page1El.className = "pagedjs_page";
    const area1 = document.createElement("div");
    area1.className = "pagedjs_page_content";
    area1.getBoundingClientRect = () => makeBoxRect(600, 0, 618, 899);
    const wrapper1 = document.createElement("div");
    const ol1 = document.createElement("ol");
    ol1.setAttribute("data-ref", "ol-1");
    const li1 = document.createElement("li");
    li1.setAttribute("data-ref", "li-1");
    li1.textContent = "1";
    li1.getBoundingClientRect = () => makeBoxRect(625, 820, 593, 24);
    const li3Overflow = document.createElement("li");
    li3Overflow.setAttribute("data-ref", "li-3");
    li3Overflow.textContent = "テスト";
    li3Overflow.getBoundingClientRect = () => makeBoxRect(2311, 0, 593, 24);
    ol1.append(li1, li3Overflow);
    wrapper1.appendChild(ol1);
    area1.appendChild(wrapper1);
    page1El.appendChild(area1);

    const tokens: string[] = [];
    const layout1 = { element: area1 };
    const page1BreakToken = { node: backcover as Node, offset: 0 };

    chunker.hooks.onPageLayout.fns.forEach((fn) =>
      fn(wrapper1, { node: sourceArticle, offset: 0 }, layout1)
    );
    chunker.hooks.beforeRenderResult.fns.forEach((fn) =>
      fn(page1BreakToken, wrapper1, layout1)
    );

    // Chunker.layout() は beforeRenderResult の直後に tokens へ登録する
    const token1 = serializeToken(page1BreakToken);
    expect(tokens.lastIndexOf(token1)).toBe(-1);
    tokens.push(token1);
    expect(page1BreakToken.node).toBe(sourceItems[2]);
    expect(token1).toContain('"node":"li-3"');

    // afterPageLayout が後から breakToken を書き換えないことも検証
    chunker.hooks.afterPageLayout.fns.forEach((fn) =>
      fn(page1El, { element: page1El, area: area1 }, page1BreakToken)
    );
    expect(page1BreakToken.node).toBe(sourceItems[2]);

    // Page 2: 巻き戻された li3 が可視領域内に描画され、再度 backcover で改ページされる
    const page2El = document.createElement("div");
    page2El.className = "pagedjs_page";
    const area2 = document.createElement("div");
    area2.className = "pagedjs_page_content";
    area2.getBoundingClientRect = () => makeBoxRect(600, 0, 618, 899);
    const wrapper2 = document.createElement("div");
    const ol2 = document.createElement("ol");
    ol2.setAttribute("data-ref", "ol-1");
    ol2.setAttribute("data-split-from", "ol-1");
    const li3Visible = document.createElement("li");
    li3Visible.setAttribute("data-ref", "li-3");
    li3Visible.textContent = "テスト";
    li3Visible.getBoundingClientRect = () => makeBoxRect(625, 0, 593, 24);
    ol2.appendChild(li3Visible);
    wrapper2.appendChild(ol2);
    area2.appendChild(wrapper2);
    page2El.appendChild(area2);

    const layout2 = { element: area2 };
    const page2BreakToken = { node: backcover as Node, offset: 0 };
    chunker.hooks.onPageLayout.fns.forEach((fn) =>
      fn(wrapper2, page1BreakToken, layout2)
    );
    chunker.hooks.beforeRenderResult.fns.forEach((fn) =>
      fn(page2BreakToken, wrapper2, layout2)
    );

    const token2 = serializeToken(page2BreakToken);
    expect(tokens.lastIndexOf(token2)).toBe(-1);
    expect(page2BreakToken.node).toBe(backcover);
    expect(token2).toContain('"node":"backcover-1"');
  });

  it("synthesizes an overflow Range in onOverflow when Paged.js misses a trailing overflowing <li> at document end (#327)", async () => {
    render(
      <PagedPreviewPane
        documentId="doc-li-end-of-doc-overflow"
        markdown="# 本文"
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        autoUpdate={true}
        onToggleAutoUpdate={vi.fn()}
        showMarginGuides={false}
        onToggleMarginGuides={vi.fn()}
        layoutMode="single"
        onLayoutModeChange={vi.fn()}
      />
    );

    await waitFor(() => expect(previewQueue.length).toBe(1));
    const { chunker } = previewQueue[0];
    const { sourceItems } = buildSourceListDoc();

    const pageEl = document.createElement("div");
    pageEl.className = "pagedjs_page";
    const area = document.createElement("div");
    area.className = "pagedjs_page_content";
    area.getBoundingClientRect = () => makeBoxRect(600, 0, 618, 899);
    const wrapper = document.createElement("div");
    const ol = document.createElement("ol");
    ol.setAttribute("data-ref", "ol-1");
    const li1 = document.createElement("li");
    li1.setAttribute("data-ref", "li-1");
    li1.textContent = "1";
    li1.getBoundingClientRect = () => makeBoxRect(625, 840, 593, 24);
    const li2 = document.createElement("li");
    li2.setAttribute("data-ref", "li-2");
    li2.textContent = "末尾項目";
    li2.getBoundingClientRect = () => makeBoxRect(2311, 0, 593, 24);
    ol.append(li1, li2);
    wrapper.appendChild(ol);
    area.appendChild(wrapper);
    pageEl.appendChild(area);

    const layout = { element: area };
    const overflowResults = chunker.hooks.onOverflow.fns.map((fn) =>
      fn(undefined, wrapper, makeBoxRect(600, 0, 618, 899), layout)
    );
    const synthesized = overflowResults.find(
      (r): r is Range => r instanceof Range
    );
    expect(synthesized).toBeDefined();
    expect(synthesized!.startContainer).toBe(ol);
    expect(synthesized!.startOffset).toBe(1);

    // すでに開始トークンが同じ <li> を指す場合は無限ループ防止のため Range を生成しない
    chunker.hooks.onPageLayout.fns.forEach((fn) =>
      fn(wrapper, { node: sourceItems[1], offset: 0 }, layout)
    );
    const guardedResults = chunker.hooks.onOverflow.fns.map((fn) =>
      fn(undefined, wrapper, makeBoxRect(600, 0, 618, 899), layout)
    );
    expect(guardedResults.find((r) => typeof r !== "undefined")).toBeUndefined();
  });

  it("reclaims the final <li> of an unsplit <ol> pushed into column overflow before a following callout (130-rep case)", () => {
    const { sourceItems, callout } = buildSourceListDoc();

    const pageEl = document.createElement("div");
    pageEl.className = "pagedjs_page";
    const area = document.createElement("div");
    area.className = "pagedjs_page_content";
    area.getBoundingClientRect = () => makeBoxRect(600, -150, 618, 899);

    const wrapper = document.createElement("div");
    const article = document.createElement("article");
    article.setAttribute("data-ref", "art-1");
    article.setAttribute("data-split-to", "art-1");
    const main = document.createElement("main");
    main.setAttribute("data-ref", "main-1");
    main.setAttribute("data-split-to", "main-1");
    const ol = document.createElement("ol");
    ol.setAttribute("data-ref", "ol-1");
    ol.setAttribute("start", "1");

    const li1 = document.createElement("li");
    li1.setAttribute("data-ref", "li-1");
    li1.setAttribute("data-item-num", "1");
    li1.textContent = "1";
    li1.getBoundingClientRect = () => makeBoxRect(625, 650, 593, 24);

    const li2 = document.createElement("li");
    li2.setAttribute("data-ref", "li-2");
    li2.setAttribute("data-item-num", "2");
    li2.textContent = "2";
    li2.getBoundingClientRect = () => makeBoxRect(625, 680, 593, 43);

    const li3 = document.createElement("li");
    li3.setAttribute("data-ref", "li-3");
    li3.setAttribute("data-item-num", "3");
    li3.textContent = "テスト";
    li3.getBoundingClientRect = () => makeBoxRect(2311, -150, 593, 24);

    ol.append(li1, li2, li3);
    main.appendChild(ol);
    article.appendChild(main);
    wrapper.appendChild(article);
    area.appendChild(wrapper);
    pageEl.appendChild(area);

    const breakToken = { node: callout as Node, offset: 0 };
    const reclaimed = reclaimColumnOverflowListItems(
      pageEl,
      { element: pageEl, area },
      breakToken
    );

    expect(reclaimed).toBe(true);
    expect(Array.from(ol.children)).toEqual([li1, li2]);
    expect(ol.getAttribute("data-split-to")).toBe("ol-1");
    expect(ol.getAttribute("data-split-original")).toBe("true");
    expect(breakToken.node).toBe(sourceItems[2]);
    expect(breakToken.offset).toBe(0);
  });

  it("removes an emptied <ol> and rewinds breakToken to <ol> when its first <li> overflows after preceding content", () => {
    const { ol: sourceOl, sourceItems } = buildSourceListDoc();

    const pageEl = document.createElement("div");
    pageEl.className = "pagedjs_page";
    const area = document.createElement("div");
    area.className = "pagedjs_page_content";
    area.getBoundingClientRect = () => makeBoxRect(600, 0, 618, 899);

    const wrapper = document.createElement("div");
    const main = document.createElement("main");
    main.setAttribute("data-ref", "main-1");
    const para = document.createElement("p");
    para.setAttribute("data-ref", "p-1");
    para.textContent = "先行段落";
    const ol = document.createElement("ol");
    ol.setAttribute("data-ref", "ol-1");
    const li1 = document.createElement("li");
    li1.setAttribute("data-ref", "li-1");
    li1.textContent = "最初の項目";
    li1.getBoundingClientRect = () => makeBoxRect(2311, 0, 593, 24);
    ol.appendChild(li1);
    main.append(para, ol);
    wrapper.appendChild(main);
    area.appendChild(wrapper);
    pageEl.appendChild(area);

    const breakToken = { node: sourceItems[1] as Node, offset: 0 };
    const reclaimed = reclaimColumnOverflowListItems(
      pageEl,
      { element: pageEl, area },
      breakToken
    );

    expect(reclaimed).toBe(true);
    expect(main.querySelector("ol")).toBeNull();
    expect(main.getAttribute("data-split-to")).toBe("main-1");
    expect(breakToken.node).toBe(sourceOl);
    expect(breakToken.offset).toBe(0);
  });

  it("reclaims a partially split leaf <li> when a client rect fragment spills into the next column, and preserves guards", () => {
    const { sourceItems, callout } = buildSourceListDoc();

    const pageEl = document.createElement("div");
    pageEl.className = "pagedjs_page";
    const area = document.createElement("div");
    area.className = "pagedjs_page_content";
    area.getBoundingClientRect = () => makeBoxRect(600, 0, 618, 899);

    const wrapper = document.createElement("div");
    const ol = document.createElement("ol");
    ol.setAttribute("data-ref", "ol-1");

    const li1 = document.createElement("li");
    li1.setAttribute("data-ref", "li-1");
    li1.textContent = "1";
    li1.getBoundingClientRect = () => makeBoxRect(625, 840, 593, 24);

    const li2 = document.createElement("li");
    li2.setAttribute("data-ref", "li-2");
    li2.textContent = "2行に跨ぐ項目";
    li2.getBoundingClientRect = () => makeBoxRect(625, 875, 2279, 24);
    li2.getClientRects = () =>
      [
        makeBoxRect(625, 875, 593, 22),
        makeBoxRect(2311, 0, 593, 22),
      ] as unknown as DOMRectList;

    ol.append(li1, li2);
    wrapper.appendChild(ol);
    area.appendChild(wrapper);
    pageEl.appendChild(area);

    const breakToken = { node: sourceItems[2] as Node, offset: 4 };
    expect(
      reclaimColumnOverflowListItems(pageEl, { element: pageEl, area }, breakToken)
    ).toBe(true);
    expect(Array.from(ol.children)).toEqual([li1]);
    expect(breakToken.node).toBe(sourceItems[1]);
    expect(breakToken.offset).toBe(0);

    // ページ先頭で先行コンテンツがない場合は無限ループ防止のため回収しない
    const soloPageEl = document.createElement("div");
    soloPageEl.className = "pagedjs_page";
    const soloArea = document.createElement("div");
    soloArea.className = "pagedjs_page_content";
    soloArea.getBoundingClientRect = () => makeBoxRect(600, 0, 618, 899);
    const soloOl = document.createElement("ol");
    soloOl.setAttribute("data-ref", "ol-1");
    const soloLi = document.createElement("li");
    soloLi.setAttribute("data-ref", "li-1");
    soloLi.textContent = "先頭項目";
    soloLi.getBoundingClientRect = () => makeBoxRect(2311, 0, 593, 24);
    soloOl.appendChild(soloLi);
    soloArea.appendChild(soloOl);
    soloPageEl.appendChild(soloArea);

    const soloBreakToken = { node: callout as Node, offset: 0 };
    expect(
      reclaimColumnOverflowListItems(
        soloPageEl,
        { element: soloPageEl, area: soloArea },
        soloBreakToken
      )
    ).toBe(false);
    expect(soloOl.children).toHaveLength(1);
    expect(soloBreakToken.node).toBe(callout);

    // 単一ページ固定の名前付きページ（cover 等）は先行要素があっても対象外
    const coverPageEl = document.createElement("div");
    coverPageEl.className = "pagedjs_page pagedjs_named_page pagedjs_cover_page";
    const coverArea = document.createElement("div");
    coverArea.className = "pagedjs_page_content";
    coverArea.getBoundingClientRect = () => makeBoxRect(600, 0, 618, 899);
    const coverOl = document.createElement("ol");
    coverOl.setAttribute("data-ref", "ol-1");
    const coverLi1 = document.createElement("li");
    coverLi1.setAttribute("data-ref", "li-1");
    coverLi1.textContent = "1";
    coverLi1.getBoundingClientRect = () => makeBoxRect(625, 840, 593, 24);
    const coverLi2 = document.createElement("li");
    coverLi2.setAttribute("data-ref", "li-2");
    coverLi2.textContent = "2";
    coverLi2.getBoundingClientRect = () => makeBoxRect(2311, 0, 593, 24);
    coverOl.append(coverLi1, coverLi2);
    coverArea.appendChild(coverOl);
    coverPageEl.appendChild(coverArea);

    const coverBreakToken = { node: sourceItems[2] as Node, offset: 0 };
    expect(
      reclaimColumnOverflowListItems(
        coverPageEl,
        { element: coverPageEl, area: coverArea },
        coverBreakToken
      )
    ).toBe(false);
    expect(coverOl.children).toHaveLength(2);
    expect(coverBreakToken.node).toBe(sourceItems[2]);
  });
});
