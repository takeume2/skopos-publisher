import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { DocumentSettingsDrawer } from "@/components/DocumentSettingsDrawer";
import { I18nProvider } from "@/components/I18nProvider";
import {
  buildExportFilename,
  DEFAULT_FILENAME_TEMPLATE,
} from "@/lib/export-filename";
import { DEFAULT_FRONTMATTER } from "@/types/document";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DocumentSettingsDrawer tabs and print notice (#10, #263, #264, #309)", () => {
  it("omits filename template and preflight controls while keeping print notice integrated into basic tab (#263, #264, #309)", () => {
    const onChangeSkipPrintHeaderFooterNotice = vi.fn();

    const { container } = render(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        skipPrintHeaderFooterNotice={false}
        onChangeSkipPrintHeaderFooterNotice={
          onChangeSkipPrintHeaderFooterNotice
        }
        onChangeFrontmatter={vi.fn()}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.queryByText("出力ファイル名")).toBeNull();
    const basicPanel = screen.getByRole("tabpanel", { name: "基本" });

    // 廃止されたファイル名テンプレート設定 UI 一式が表示されないこと
    expect(container.querySelector("#export-filename-template-input")).toBeNull();
    expect(
      within(basicPanel).queryByRole("button", { name: /タイトルのみ/ })
    ).toBeNull();
    expect(
      within(basicPanel).queryByRole("button", { name: /日付＋タイトル/ })
    ).toBeNull();
    expect(
      within(basicPanel).queryByRole("button", { name: "{recipient}" })
    ).toBeNull();
    expect(screen.queryByTestId("export-filename-preview-pdf")).toBeNull();
    expect(screen.queryByTestId("export-filename-preview-md")).toBeNull();
    expect(screen.queryByLabelText("PDFファイル名をコピー")).toBeNull();
    expect(screen.queryByLabelText("MDファイル名をコピー")).toBeNull();

    // 基本タブ末尾へ統合された印刷案内設定が正常に動作すること
    const printNoticeToggle = within(basicPanel).getByLabelText(
      "印刷前にヘッダー／フッター無効化の注意喚起を表示する"
    ) as HTMLInputElement;
    expect(printNoticeToggle.checked).toBe(true);
    fireEvent.click(printNoticeToggle);
    expect(onChangeSkipPrintHeaderFooterNotice).toHaveBeenCalledWith(true);

    // 廃止されたプリフライト ON/OFF チェックボックス・NG ワード入力欄が表示されないこと
    expect(container.querySelector("#preflight-ng-words-input")).toBeNull();
    expect(
      within(basicPanel).queryByLabelText(/プリフライトチェック/)
    ).toBeNull();
    expect(
      within(basicPanel).queryByLabelText(/カスタム NG ワード/)
    ).toBeNull();
    expect(within(basicPanel).queryAllByRole("checkbox")).toHaveLength(1);
    const titleTextarea = basicPanel.querySelector("textarea")!;
    expect(titleTextarea).toBeTruthy();
    expect(titleTextarea.classList.contains("mdpub-auto-textarea")).toBe(true);
  });

  it("generates PDF, Markdown, and Word filenames using DEFAULT_FILENAME_TEMPLATE (#263)", () => {
    const confidentialMd = [
      "---",
      'title: "報告書"',
      'date: "2026-11-26"',
      'confidential_mode: "strict"',
      'confidential_label: "CONFIDENTIAL"',
      "---",
      "",
      "# 概要",
    ].join("\n");

    expect(
      buildExportFilename(confidentialMd, "pdf", {
        template: DEFAULT_FILENAME_TEMPLATE,
      })
    ).toBe("20261126_報告書_CONFIDENTIAL.pdf");
    expect(
      buildExportFilename(confidentialMd, "md", {
        template: DEFAULT_FILENAME_TEMPLATE,
      })
    ).toBe("20261126_報告書_CONFIDENTIAL.md");
    expect(
      buildExportFilename(confidentialMd, "docx", {
        template: DEFAULT_FILENAME_TEMPLATE,
      })
    ).toBe("20261126_報告書_CONFIDENTIAL.docx");

    const publicMd = [
      "---",
      'title: "公開ガイド"',
      'date: "2026-11-26"',
      'confidential_mode: "none"',
      "---",
      "",
      "# 概要",
    ].join("\n");
    expect(
      buildExportFilename(publicMd, "pdf", {
        template: DEFAULT_FILENAME_TEMPLATE,
      })
    ).toBe("20261126_公開ガイド.pdf");
  });

  it("renders 4 WAI-ARIA tabs without details accordions, switches tabpanels on click, and localizes labels in ja and en (#309)", () => {
    const baseProps = {
      isOpen: true,
      onClose: vi.fn(),
      frontmatter: { ...DEFAULT_FRONTMATTER, back_cover: true },
      assets: {},
      skipPrintHeaderFooterNotice: false,
      onChangeSkipPrintHeaderFooterNotice: vi.fn(),
      onChangeFrontmatter: vi.fn(),
      onSaveAsset: vi.fn().mockResolvedValue(undefined),
      onRemoveAsset: vi.fn().mockResolvedValue(undefined),
    };

    const { container, rerender } = render(
      <I18nProvider locale="ja">
        <DocumentSettingsDrawer {...baseProps} />
      </I18nProvider>
    );

    expect(container.querySelectorAll("details.mdpub-settings-details")).toHaveLength(0);

    const tablist = screen.getByRole("tablist", { name: "設定カテゴリ" });
    expect(tablist.classList.contains("grid-cols-4")).toBe(true);
    expect(tablist.classList.contains("bg-slate-900")).toBe(true);

    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs).toHaveLength(4);
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      "基本",
      "構成",
      "テーマ",
      "機密",
    ]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual([
      "true",
      "false",
      "false",
      "false",
    ]);
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
    expect(tabs.map((tab) => tab.getAttribute("aria-controls"))).toEqual([
      "settings-tabpanel-basic",
      "settings-tabpanel-pageStructure",
      "settings-tabpanel-theme",
      "settings-tabpanel-confidential",
    ]);
    expect(tabs[0].classList.contains("border-sky-400")).toBe(true);
    expect(tabs[0].classList.contains("bg-slate-800")).toBe(true);
    expect(tabs[1].classList.contains("border-transparent")).toBe(true);
    expect(
      tabs.every((tab) => tab.querySelector("span")?.classList.contains("whitespace-nowrap"))
    ).toBe(true);

    const initialPanel = screen.getByRole("tabpanel");
    expect(initialPanel.id).toBe("settings-tabpanel-basic");
    expect(initialPanel.getAttribute("aria-labelledby")).toBe("settings-tab-basic");
    expect(initialPanel.classList.contains("bg-slate-950")).toBe(true);
    expect(
      Array.from(initialPanel.querySelectorAll("h4")).map((el) => el.textContent?.trim())
    ).toEqual(["文書メタデータ", "用紙・印刷設定"]);
    expect(within(initialPanel).getByLabelText("文書言語")).toBeTruthy();

    // 構成タブへ切替
    fireEvent.click(tabs[1]);
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(tabs[1].classList.contains("border-sky-400")).toBe(true);
    expect(tabs[0].getAttribute("aria-selected")).toBe("false");
    const pagePanel = screen.getByRole("tabpanel");
    expect(pagePanel.id).toBe("settings-tabpanel-pageStructure");
    expect(pagePanel.getAttribute("aria-labelledby")).toBe("settings-tab-pageStructure");
    expect(
      Array.from(pagePanel.querySelectorAll("h4")).map((el) => el.textContent?.trim())
    ).toEqual(["表紙", "目次", "裏表紙（奥付）", "ロゴ", "脚注"]);
    const backCoverTextarea = pagePanel.querySelector("textarea")!;
    expect(backCoverTextarea.classList.contains("mdpub-auto-textarea")).toBe(true);

    // テーマタブへ切替
    fireEvent.click(tabs[2]);
    const themePanel = screen.getByRole("tabpanel");
    expect(themePanel.id).toBe("settings-tabpanel-theme");
    expect(themePanel.getAttribute("aria-labelledby")).toBe("settings-tab-theme");
    expect(
      Array.from(themePanel.querySelectorAll("h4")).map((el) => el.textContent?.trim())
    ).toEqual(["テーマ選択", "カラー・見出し", "タイポグラフィ"]);

    // 機密タブへ切替
    fireEvent.click(tabs[3]);
    const confPanel = screen.getByRole("tabpanel");
    expect(confPanel.id).toBe("settings-tabpanel-confidential");
    expect(confPanel.getAttribute("aria-labelledby")).toBe("settings-tab-confidential");
    expect(within(confPanel).getByLabelText(/1\. 機密表示なし/)).toBeTruthy();

    // 英語ロケールでタブラベルと tablist aria-label が切り替わること
    rerender(
      <I18nProvider locale="en">
        <DocumentSettingsDrawer
          {...baseProps}
          frontmatter={{
            ...baseProps.frontmatter,
            confidential_mode: "strict",
          }}
        />
      </I18nProvider>
    );
    const enTablist = screen.getByRole("tablist", { name: "Settings categories" });
    expect(
      within(enTablist)
        .getAllByRole("tab")
        .map((tab) => tab.textContent?.trim())
    ).toEqual(["Basic", "Pages", "Theme", "Security"]);
    expect(
      screen
        .getByRole("tabpanel")
        .firstElementChild?.getAttribute("data-confidential-active")
    ).toBe("true");
  });

  it("switches tabs with ArrowRight, ArrowLeft (wrapping at ends), Home, and End keys (#309)", () => {
    render(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        onChangeFrontmatter={vi.fn()}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const tabs = screen.getAllByRole("tab");
    tabs[0].focus();

    fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[1]);
    expect(screen.getByRole("tabpanel").id).toBe("settings-tabpanel-pageStructure");

    fireEvent.keyDown(tabs[1], { key: "ArrowRight" });
    expect(tabs[2].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[2]);

    fireEvent.keyDown(tabs[2], { key: "ArrowRight" });
    expect(tabs[3].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[3]);

    // 末尾から ArrowRight で先頭へループ
    fireEvent.keyDown(tabs[3], { key: "ArrowRight" });
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[0]);

    // 先頭から ArrowLeft で末尾へループ
    fireEvent.keyDown(tabs[0], { key: "ArrowLeft" });
    expect(tabs[3].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[3]);
    expect(screen.getByRole("tabpanel").id).toBe("settings-tabpanel-confidential");

    // Home / End で先頭・末尾へ移動
    fireEvent.keyDown(tabs[3], { key: "Home" });
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[0]);

    fireEvent.keyDown(tabs[0], { key: "End" });
    expect(tabs[3].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[3]);
  });

  it("preserves and restores scrollTop independently per tab across click and keyboard switches (#309)", () => {
    render(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        onChangeFrontmatter={vi.fn()}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const tabs = screen.getAllByRole("tab");
    const scrollContainer = screen.getByRole("tabpanel");

    // 基本タブでスクロール位置を設定
    scrollContainer.scrollTop = 180;
    fireEvent.scroll(scrollContainer);

    // 構成タブへ切替 → 未スクロールなので 0
    fireEvent.click(tabs[1]);
    expect(scrollContainer.scrollTop).toBe(0);

    // 構成タブでスクロール位置を設定
    scrollContainer.scrollTop = 95;
    fireEvent.scroll(scrollContainer);

    // キーボード操作でテーマタブへ切替 → 未スクロールなので 0
    fireEvent.keyDown(tabs[1], { key: "ArrowRight" });
    expect(scrollContainer.scrollTop).toBe(0);

    // テーマタブで直接 scrollTop を変更（scrollイベント無しでも切替時に保存されること）
    scrollContainer.scrollTop = 240;

    // 基本タブへ戻る → 180 が復元される
    fireEvent.click(tabs[0]);
    expect(scrollContainer.scrollTop).toBe(180);

    // 構成タブへ切替 → 95 が復元される
    fireEvent.click(tabs[1]);
    expect(scrollContainer.scrollTop).toBe(95);

    // キーボードでテーマタブへ切替 → 240 が復元される
    fireEvent.keyDown(tabs[1], { key: "ArrowRight" });
    expect(scrollContainer.scrollTop).toBe(240);

    // Home キーで基本タブへ戻る → 180 が復元される
    fireEvent.keyDown(tabs[2], { key: "Home" });
    expect(scrollContainer.scrollTop).toBe(180);
  });

  it("renders persistent 4-chip status summary bar across tabs, formats confidentiality/pages/theme/paper in ja and en, and jumps to target tabs on click (#314)", () => {
    const baseProps = {
      isOpen: true,
      onClose: vi.fn(),
      assets: {},
      onChangeFrontmatter: vi.fn(),
      onSaveAsset: vi.fn().mockResolvedValue(undefined),
      onRemoveAsset: vi.fn().mockResolvedValue(undefined),
    };

    const { rerender } = render(
      <I18nProvider locale="ja">
        <DocumentSettingsDrawer
          {...baseProps}
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            confidential_mode: "none",
            cover: true,
            toc: true,
            back_cover: true,
            theme: "business",
            page_size: "A4",
            orientation: "portrait",
          }}
        />
      </I18nProvider>
    );

    const statusBar = screen.getByRole("group", { name: "現在の設定サマリー" });
    const chips = within(statusBar).getAllByRole("button");
    expect(chips).toHaveLength(4);
    expect(chips.every((btn) => btn.getAttribute("type") === "button")).toBe(true);
    expect(chips.map((btn) => btn.textContent?.trim())).toEqual([
      "機密: なし",
      "表紙・目次・奥付",
      "Business",
      "A4縦",
    ]);
    expect(chips[0].getAttribute("data-confidential-active")).toBeNull();
    expect(chips[0].className).toContain("text-slate-400");
    expect(chips[0].className).not.toContain("amber");

    // 機密チップクリック → confidential タブへ遷移し、サマリーバーは常時表示を維持
    fireEvent.click(chips[0]);
    expect(screen.getByRole("tabpanel").id).toBe("settings-tabpanel-confidential");
    expect(screen.getByRole("group", { name: "現在の設定サマリー" })).toBeTruthy();

    // ページ構成チップクリック → pageStructure タブへ遷移
    fireEvent.click(chips[1]);
    expect(screen.getByRole("tabpanel").id).toBe("settings-tabpanel-pageStructure");
    expect(screen.getByRole("group", { name: "現在の設定サマリー" })).toBeTruthy();

    // テーマチップクリック → theme タブへ遷移
    fireEvent.click(chips[2]);
    expect(screen.getByRole("tabpanel").id).toBe("settings-tabpanel-theme");
    expect(screen.getByRole("group", { name: "現在の設定サマリー" })).toBeTruthy();

    // 用紙・向きチップクリック → basic タブへ遷移
    fireEvent.click(chips[3]);
    expect(screen.getByRole("tabpanel").id).toBe("settings-tabpanel-basic");

    // standard モード（アンバー強調）＋ 一部構成のみ ON ＋ Technical ＋ A4横
    rerender(
      <I18nProvider locale="ja">
        <DocumentSettingsDrawer
          {...baseProps}
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            confidential_mode: "standard",
            confidential_label: "社外秘",
            cover: true,
            toc: false,
            back_cover: true,
            theme: "technical",
            page_size: "A4",
            orientation: "landscape",
          }}
        />
      </I18nProvider>
    );
    const stdChips = within(
      screen.getByRole("group", { name: "現在の設定サマリー" })
    ).getAllByRole("button");
    expect(stdChips.map((btn) => btn.textContent?.trim())).toEqual([
      "標準: 社外秘",
      "表紙・奥付",
      "Technical",
      "A4横",
    ]);
    expect(stdChips[0].getAttribute("data-confidential-active")).toBe("true");
    expect(stdChips[0].className).toContain("amber");

    // strict モード（アンバー強調）＋ 全構成 OFF ＋ Minimal ＋ B5縦
    rerender(
      <I18nProvider locale="ja">
        <DocumentSettingsDrawer
          {...baseProps}
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            confidential_mode: "strict",
            confidential_label: "CONFIDENTIAL",
            cover: false,
            toc: false,
            back_cover: false,
            theme: "minimal",
            page_size: "B5",
            orientation: "portrait",
          }}
        />
      </I18nProvider>
    );
    const strictChips = within(
      screen.getByRole("group", { name: "現在の設定サマリー" })
    ).getAllByRole("button");
    expect(strictChips.map((btn) => btn.textContent?.trim())).toEqual([
      "厳格: CONFIDENTIAL",
      "表紙なし",
      "Minimal",
      "B5縦",
    ]);
    expect(strictChips[0].getAttribute("data-confidential-active")).toBe("true");
    expect(strictChips[0].className).toContain("amber");

    // 英語ロケール: none / 全構成 ON / A4 P
    rerender(
      <I18nProvider locale="en">
        <DocumentSettingsDrawer
          {...baseProps}
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            confidential_mode: "none",
            cover: true,
            toc: true,
            back_cover: true,
            theme: "business",
            page_size: "A4",
            orientation: "portrait",
          }}
        />
      </I18nProvider>
    );
    const enChipsNone = within(
      screen.getByRole("group", { name: "Current settings summary" })
    ).getAllByRole("button");
    expect(enChipsNone.map((btn) => btn.textContent?.trim())).toEqual([
      "Conf: None",
      "Cover · TOC · Back",
      "Business",
      "A4 P",
    ]);
    expect(enChipsNone[0].getAttribute("data-confidential-active")).toBeNull();

    // 英語ロケール: strict / 全構成 OFF / Letter L
    rerender(
      <I18nProvider locale="en">
        <DocumentSettingsDrawer
          {...baseProps}
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            confidential_mode: "strict",
            confidential_label: "CONFIDENTIAL",
            cover: false,
            toc: false,
            back_cover: false,
            theme: "technical",
            page_size: "Letter",
            orientation: "landscape",
          }}
        />
      </I18nProvider>
    );
    const enChipsStrict = within(
      screen.getByRole("group", { name: "Current settings summary" })
    ).getAllByRole("button");
    expect(enChipsStrict.map((btn) => btn.textContent?.trim())).toEqual([
      "Strict: CONFIDENTIAL",
      "No Cover",
      "Technical",
      "Letter L",
    ]);
    expect(enChipsStrict[0].getAttribute("data-confidential-active")).toBe("true");
    expect(enChipsStrict[0].className).toContain("amber");
  });
});
