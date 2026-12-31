import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { TopToolbar } from "@/components/TopToolbar";

describe("TopToolbar accessibility & motion preferences", () => {
  afterEach(() => {
    cleanup();
  });

  function renderToolbar(
    overrides?: Partial<React.ComponentProps<typeof TopToolbar>>
  ) {
    return render(
      <TopToolbar
        title="サンプル文書"
        saveStatus="saved"
        viewMode="split"
        onViewModeChange={vi.fn()}
        onImportMarkdown={vi.fn()}
        onImportFolder={vi.fn()}
        onExportMarkdown={vi.fn()}
        onPrint={vi.fn()}
        isSidebarOpen={true}
        onToggleSidebar={vi.fn()}
        isSettingsOpen={false}
        onToggleSettings={vi.fn()}
        {...overrides}
      />
    );
  }

  it("reflects active viewMode via aria-pressed on mode toggle buttons", () => {
    renderToolbar({ viewMode: "preview" });

    expect(
      screen.getByRole("button", { name: /エディタのみ/ }).getAttribute("aria-pressed")
    ).toBe("false");
    expect(
      screen.getByRole("button", { name: /分割表示/ }).getAttribute("aria-pressed")
    ).toBe("false");
    expect(
      screen.getByRole("button", { name: /プレビューのみ/ }).getAttribute("aria-pressed")
    ).toBe("true");
  });

  it("applies motion-reduce:animate-none to the saving indicator spinner", () => {
    const { container } = renderToolbar({ saveStatus: "saving" });
    const spinner = container.querySelector("svg.animate-spin");
    expect(spinner).toBeTruthy();
    expect(spinner?.getAttribute("class")).toContain("motion-reduce:animate-none");
  });

  it("does not expose destructive sample reset button in the top toolbar (#63)", () => {
    renderToolbar();
    expect(screen.queryByRole("button", { name: /サンプル/ })).toBeNull();
  });

  it("replaces view-mode buttons with popout controls while preview is popped out, and exposes popout icon button otherwise (#64)", () => {
    const onOpenPopoutPreview = vi.fn();
    const onFocusPopoutPreview = vi.fn();
    const onDockPopoutPreview = vi.fn();

    const { rerender } = renderToolbar({
      viewMode: "editor",
      isPreviewPoppedOut: false,
      onOpenPopoutPreview,
      onFocusPopoutPreview,
      onDockPopoutPreview,
    });

    expect(screen.getByRole("group", { name: "表示モード切替" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "プレビューを別ウィンドウで開く" })
    ).toBeTruthy();
    expect(screen.queryByText("別ウィンドウ表示中")).toBeNull();

    rerender(
      <TopToolbar
        title="サンプル文書"
        saveStatus="saved"
        viewMode="editor"
        onViewModeChange={vi.fn()}
        isPreviewPoppedOut={true}
        onOpenPopoutPreview={onOpenPopoutPreview}
        onFocusPopoutPreview={onFocusPopoutPreview}
        onDockPopoutPreview={onDockPopoutPreview}
        onImportMarkdown={vi.fn()}
        onImportFolder={vi.fn()}
        onExportMarkdown={vi.fn()}
        onPrint={vi.fn()}
        isSidebarOpen={true}
        onToggleSidebar={vi.fn()}
        isSettingsOpen={false}
        onToggleSettings={vi.fn()}
      />
    );

    expect(screen.queryByRole("group", { name: "表示モード切替" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "プレビューを別ウィンドウで開く" })
    ).toBeNull();
    expect(screen.getByText("別ウィンドウ表示中")).toBeTruthy();
    expect(screen.getByRole("button", { name: "前面へ" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "メインに戻す" })).toBeTruthy();
  });

  it("renders Word export button with busy/disabled state when onExportDocx is provided (#97)", () => {
    const onExportDocx = vi.fn();
    const { rerender } = renderToolbar({
      onExportDocx,
      isExportingDocx: false,
    });

    const btn = screen.getByRole("button", { name: "Word出力" });
    expect(btn).toBeTruthy();
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    btn.click();
    expect(onExportDocx).toHaveBeenCalledTimes(1);

    rerender(
      <TopToolbar
        title="サンプル文書"
        saveStatus="saved"
        viewMode="split"
        onViewModeChange={vi.fn()}
        onImportMarkdown={vi.fn()}
        onImportFolder={vi.fn()}
        onExportMarkdown={vi.fn()}
        onExportDocx={onExportDocx}
        isExportingDocx={true}
        onPrint={vi.fn()}
        isSidebarOpen={true}
        onToggleSidebar={vi.fn()}
        isSettingsOpen={false}
        onToggleSettings={vi.fn()}
      />
    );

    const busyBtn = screen.getByRole("button", { name: "Word生成中..." });
    expect((busyBtn as HTMLButtonElement).disabled).toBe(true);
    expect(busyBtn.getAttribute("aria-busy")).toBe("true");
  });

  it("renders HTML export button with busy/disabled state when onExportHtml is provided (#343)", () => {
    const onExportHtml = vi.fn();
    const { rerender } = renderToolbar();

    expect(screen.queryByRole("button", { name: "HTML出力" })).toBeNull();

    rerender(
      <TopToolbar
        title="サンプル文書"
        saveStatus="saved"
        viewMode="split"
        onViewModeChange={vi.fn()}
        onImportMarkdown={vi.fn()}
        onImportFolder={vi.fn()}
        onExportMarkdown={vi.fn()}
        onExportHtml={onExportHtml}
        isExportingHtml={false}
        onPrint={vi.fn()}
        isSidebarOpen={true}
        onToggleSidebar={vi.fn()}
        isSettingsOpen={false}
        onToggleSettings={vi.fn()}
      />
    );

    const btn = screen.getByRole("button", { name: "HTML出力" });
    expect(btn).toBeTruthy();
    expect(btn.getAttribute("title")).toBe(
      "現在の文書を単体 HTML (.html) として出力"
    );
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    expect(btn.getAttribute("aria-busy")).toBeNull();
    btn.click();
    expect(onExportHtml).toHaveBeenCalledTimes(1);

    rerender(
      <TopToolbar
        title="サンプル文書"
        saveStatus="saved"
        viewMode="split"
        onViewModeChange={vi.fn()}
        onImportMarkdown={vi.fn()}
        onImportFolder={vi.fn()}
        onExportMarkdown={vi.fn()}
        onExportHtml={onExportHtml}
        isExportingHtml={true}
        onPrint={vi.fn()}
        isSidebarOpen={true}
        onToggleSidebar={vi.fn()}
        isSettingsOpen={false}
        onToggleSettings={vi.fn()}
      />
    );

    const busyBtn = screen.getByRole("button", { name: "HTML生成中..." });
    expect((busyBtn as HTMLButtonElement).disabled).toBe(true);
    expect(busyBtn.getAttribute("aria-busy")).toBe("true");
  });

  it("renders help/about icon button when onOpenAbout is provided and hides it when omitted (#342)", () => {
    const onOpenAbout = vi.fn();
    const { rerender } = renderToolbar();

    expect(
      screen.queryByRole("button", { name: "ヘルプ・このアプリについて" })
    ).toBeNull();

    rerender(
      <TopToolbar
        title="サンプル文書"
        saveStatus="saved"
        viewMode="split"
        onViewModeChange={vi.fn()}
        onImportMarkdown={vi.fn()}
        onImportFolder={vi.fn()}
        onExportMarkdown={vi.fn()}
        onPrint={vi.fn()}
        isSidebarOpen={true}
        onToggleSidebar={vi.fn()}
        isSettingsOpen={false}
        onToggleSettings={vi.fn()}
        onOpenAbout={onOpenAbout}
      />
    );

    const helpBtn = screen.getByRole("button", {
      name: "ヘルプ・このアプリについて",
    });
    expect(helpBtn).toBeTruthy();
    expect(helpBtn.getAttribute("title")).toBe("ヘルプ・このアプリについて");
    helpBtn.click();
    expect(onOpenAbout).toHaveBeenCalledTimes(1);
  });
});
