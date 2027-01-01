import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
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

  it("renders Word export inside Export menu with busy/disabled state when onExportDocx is provided (#97, #358)", () => {
    const onExportDocx = vi.fn();
    const { rerender } = renderToolbar({
      onExportDocx,
      isExportingDocx: false,
    });

    expect(screen.queryByRole("button", { name: "Word出力" })).toBeNull();
    const exportTrigger = screen.getByRole("button", { name: "出力" });
    expect(exportTrigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(exportTrigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(exportTrigger);
    expect(exportTrigger.getAttribute("aria-expanded")).toBe("true");

    const item = screen.getByRole("menuitem", { name: "Word出力" });
    expect(item).toBeTruthy();
    expect((item as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(item);
    expect(onExportDocx).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();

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

    const busyTrigger = screen.getByRole("button", { name: "出力" });
    expect(busyTrigger.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(busyTrigger);

    const busyItem = screen.getByRole("menuitem", { name: "Word生成中..." });
    expect((busyItem as HTMLButtonElement).disabled).toBe(true);
    expect(busyItem.getAttribute("aria-busy")).toBe("true");
  });

  it("renders HTML export inside Export menu with busy/disabled state when onExportHtml is provided (#343, #358)", () => {
    const onExportHtml = vi.fn();
    const { rerender } = renderToolbar();

    expect(screen.queryByRole("button", { name: "出力" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "HTML出力" })).toBeNull();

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

    fireEvent.click(screen.getByRole("button", { name: "出力" }));
    const item = screen.getByRole("menuitem", { name: "HTML出力" });
    expect(item).toBeTruthy();
    expect(item.getAttribute("title")).toBe(
      "現在の文書を単体 HTML (.html) として出力"
    );
    expect((item as HTMLButtonElement).disabled).toBe(false);
    expect(item.getAttribute("aria-busy")).toBeNull();
    fireEvent.click(item);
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

    fireEvent.click(screen.getByRole("button", { name: "出力" }));
    const busyItem = screen.getByRole("menuitem", { name: "HTML生成中..." });
    expect((busyItem as HTMLButtonElement).disabled).toBe(true);
    expect(busyItem.getAttribute("aria-busy")).toBe("true");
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

  it("places symmetric PanelLeft and PanelRight icon buttons at opposite edges with a vertical separator and keeps JA/EN & ? exposed (#358)", () => {
    const onToggleSettings = vi.fn();
    const onLocaleChange = vi.fn();
    const onOpenAbout = vi.fn();
    const { container, rerender } = renderToolbar({
      isSidebarOpen: true,
      isSettingsOpen: false,
      onToggleSettings,
      onLocaleChange,
      onOpenAbout,
    });

    const header = container.querySelector("header");
    expect(header).toBeTruthy();
    const buttons = Array.from(header!.querySelectorAll("button"));
    const leftToggle = screen.getByRole("button", {
      name: "サイドバー（文書・見出し・画像）を開閉",
    });
    const rightToggle = screen.getByRole("button", {
      name: "ドキュメント設定パネルを開閉",
    });

    expect(buttons[0]).toBe(leftToggle);
    expect(buttons[buttons.length - 1]).toBe(rightToggle);
    expect(screen.queryByRole("button", { name: "設定" })).toBeNull();
    expect(rightToggle.getAttribute("aria-expanded")).toBe("false");
    expect(rightToggle.getAttribute("title")).toBe(
      "ドキュメント設定パネルを開閉"
    );
    expect(rightToggle.className).toContain("p-1.5");

    const separator = rightToggle.previousElementSibling;
    expect(separator).toBeTruthy();
    expect(separator?.getAttribute("class")).toContain("h-5 w-px bg-slate-700");

    expect(screen.getByRole("group", { name: "言語切替" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "ヘルプ・このアプリについて" })
    ).toBeTruthy();

    fireEvent.click(rightToggle);
    expect(onToggleSettings).toHaveBeenCalledTimes(1);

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
        isSettingsOpen={true}
        onToggleSettings={onToggleSettings}
        onLocaleChange={onLocaleChange}
        onOpenAbout={onOpenAbout}
      />
    );

    expect(
      screen
        .getByRole("button", { name: "ドキュメント設定パネルを開閉" })
        .getAttribute("aria-expanded")
    ).toBe("true");
  });

  it("groups file import/export actions into File menu and hides ZIP export when omitted (#358)", () => {
    const onExportMarkdown = vi.fn();
    const onExportZip = vi.fn();
    const { rerender } = renderToolbar({ onExportMarkdown });

    const fileTrigger = screen.getByRole("button", { name: "ファイル" });
    expect(fileTrigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(fileTrigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(fileTrigger);
    expect(fileTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("menu", { name: "ファイル" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "フォルダ読込" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: ".md/ZIP読込" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: ".md保存" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "ZIP保存" })).toBeNull();

    fireEvent.click(screen.getByRole("menuitem", { name: ".md保存" }));
    expect(onExportMarkdown).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();

    rerender(
      <TopToolbar
        title="サンプル文書"
        saveStatus="saved"
        viewMode="split"
        onViewModeChange={vi.fn()}
        onImportMarkdown={vi.fn()}
        onImportFolder={vi.fn()}
        onExportMarkdown={onExportMarkdown}
        onExportZip={onExportZip}
        onPrint={vi.fn()}
        isSidebarOpen={true}
        onToggleSidebar={vi.fn()}
        isSettingsOpen={false}
        onToggleSettings={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "ファイル" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "ZIP保存" }));
    expect(onExportZip).toHaveBeenCalledTimes(1);
  });

  it("allows only one dropdown open at a time and closes on outside click or Escape (#358)", () => {
    renderToolbar({
      onExportHtml: vi.fn(),
      onExportDocx: vi.fn(),
    });

    const fileTrigger = screen.getByRole("button", { name: "ファイル" });
    const exportTrigger = screen.getByRole("button", { name: "出力" });

    fireEvent.click(fileTrigger);
    expect(fileTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(exportTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getAllByRole("menu")).toHaveLength(1);

    // Switching directly to Export closes File
    fireEvent.click(exportTrigger);
    expect(fileTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(exportTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByRole("menu")).toHaveLength(1);

    // Outside click closes menu
    fireEvent.mouseDown(document.body);
    expect(exportTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();

    // Escape closes menu and restores focus to trigger
    fireEvent.click(fileTrigger);
    expect(screen.getByRole("menu", { name: "ファイル" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(fileTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(fileTrigger);
  });
});
