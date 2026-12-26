import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { DocumentSettingsDrawer } from "@/components/DocumentSettingsDrawer";
import {
  buildExportFilename,
  DEFAULT_FILENAME_TEMPLATE,
} from "@/lib/export-filename";
import { DEFAULT_FRONTMATTER } from "@/types/document";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DocumentSettingsDrawer export section (#10, #263, #264)", () => {
  it("omits filename template and preflight controls while keeping print notice intact (#263, #264)", () => {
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

    const exportSection = screen.getByText("出力ファイル名").closest("details")!;

    // 廃止されたファイル名テンプレート設定 UI 一式が表示されないこと
    expect(container.querySelector("#export-filename-template-input")).toBeNull();
    expect(
      within(exportSection).queryByRole("button", { name: /タイトルのみ/ })
    ).toBeNull();
    expect(
      within(exportSection).queryByRole("button", { name: /日付＋タイトル/ })
    ).toBeNull();
    expect(
      within(exportSection).queryByRole("button", { name: "{recipient}" })
    ).toBeNull();
    expect(screen.queryByTestId("export-filename-preview-pdf")).toBeNull();
    expect(screen.queryByTestId("export-filename-preview-md")).toBeNull();
    expect(screen.queryByLabelText("PDFファイル名をコピー")).toBeNull();
    expect(screen.queryByLabelText("MDファイル名をコピー")).toBeNull();

    // 同セクション内の印刷案内設定のみが残り正常に動作すること
    const printNoticeToggle = within(exportSection).getByLabelText(
      "印刷前にヘッダー／フッター無効化の注意喚起を表示する"
    ) as HTMLInputElement;
    expect(printNoticeToggle.checked).toBe(true);
    fireEvent.click(printNoticeToggle);
    expect(onChangeSkipPrintHeaderFooterNotice).toHaveBeenCalledWith(true);

    // 廃止されたプリフライト ON/OFF チェックボックス・NG ワード入力欄が表示されないこと
    expect(container.querySelector("#preflight-ng-words-input")).toBeNull();
    expect(
      within(exportSection).queryByLabelText(/プリフライトチェック/)
    ).toBeNull();
    expect(
      within(exportSection).queryByLabelText(/カスタム NG ワード/)
    ).toBeNull();
    expect(within(exportSection).queryAllByRole("checkbox")).toHaveLength(1);
    expect(exportSection.querySelectorAll("textarea")).toHaveLength(0);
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

  it("renders 5 settings sections in frequency-optimized order with top 2 open and bottom 3 collapsed, and applies auto-sizing class to textareas", () => {
    const { container } = render(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={{ ...DEFAULT_FRONTMATTER, back_cover: true }}
        assets={{}}
        onChangeFrontmatter={vi.fn()}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const detailsList = Array.from(
      container.querySelectorAll<HTMLDetailsElement>("details.mdpub-settings-details")
    );
    expect(detailsList).toHaveLength(5);
    expect(detailsList.map((el) => el.open)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);

    const summaries = detailsList.map(
      (el) =>
        el.querySelector("summary .mdpub-settings-title")?.textContent?.trim() ??
        ""
    );
    expect(summaries).toEqual([
      "基本・用紙設定",
      "ページ構成（表紙・目次・奥付）",
      "デザインテーマ & カスタマイズ",
      "機密表示・透かし設定",
      "出力ファイル名",
    ]);

    // Native <summary> click toggles <details> open state (initially open section)
    const firstDetails = detailsList[0];
    const firstSummary = firstDetails.querySelector("summary")!;
    fireEvent.click(firstSummary);
    expect(firstDetails.open).toBe(false);
    fireEvent.click(firstSummary);
    expect(firstDetails.open).toBe(true);

    // Native <summary> click toggles <details> open state (initially collapsed section)
    const thirdDetails = detailsList[2];
    const thirdSummary = thirdDetails.querySelector("summary")!;
    fireEvent.click(thirdSummary);
    expect(thirdDetails.open).toBe(true);
    fireEvent.click(thirdSummary);
    expect(thirdDetails.open).toBe(false);

    // Title and back_cover_text textareas carry the field-sizing helper class
    const textareas = Array.from(container.querySelectorAll("textarea"));
    expect(textareas).toHaveLength(2);
    expect(
      textareas.every((el) => el.classList.contains("mdpub-auto-textarea"))
    ).toBe(true);
  });

  it("renders card separation, opaque sticky summaries, scroll-pt-12, current-value badges, and subgroup headings (#307)", () => {
    const baseProps = {
      isOpen: true,
      onClose: vi.fn(),
      assets: {},
      skipPrintHeaderFooterNotice: false,
      onChangeSkipPrintHeaderFooterNotice: vi.fn(),
      onChangeFrontmatter: vi.fn(),
      onSaveAsset: vi.fn().mockResolvedValue(undefined),
      onRemoveAsset: vi.fn().mockResolvedValue(undefined),
    };

    const { container, rerender } = render(
      <DocumentSettingsDrawer
        {...baseProps}
        frontmatter={DEFAULT_FRONTMATTER}
      />
    );

    const scrollContainer = container.querySelector(".overflow-y-auto")!;
    expect(scrollContainer.classList.contains("bg-slate-950")).toBe(true);
    expect(scrollContainer.classList.contains("p-2.5")).toBe(true);
    expect(scrollContainer.classList.contains("space-y-2.5")).toBe(true);
    expect(scrollContainer.classList.contains("scroll-pt-12")).toBe(true);
    expect(scrollContainer.classList.contains("divide-y")).toBe(false);

    const detailsList = Array.from(
      container.querySelectorAll<HTMLDetailsElement>(
        "details.mdpub-settings-details"
      )
    );
    expect(detailsList).toHaveLength(5);

    for (const details of detailsList) {
      expect(details.classList.contains("rounded-lg")).toBe(true);
      expect(details.classList.contains("border-slate-800")).toBe(true);
      expect(details.classList.contains("bg-slate-900")).toBe(true);
      expect(details.classList.contains("open:border-slate-700")).toBe(true);
      expect(details.classList.contains("overflow-hidden")).toBe(false);

      const summary = details.querySelector("summary.mdpub-settings-summary")!;
      expect(summary.classList.contains("sticky")).toBe(true);
      expect(summary.classList.contains("top-0")).toBe(true);
      expect(summary.classList.contains("z-10")).toBe(true);
      expect(summary.classList.contains("bg-slate-800")).toBe(true);
      expect(summary.classList.contains("border-b")).toBe(true);
      expect(summary.classList.contains("border-transparent")).toBe(true);
      expect(summary.className).not.toMatch(/backdrop-blur/);
      expect(
        summary.querySelectorAll("button, a, input, select, textarea")
      ).toHaveLength(0);

      const icon = summary.querySelector(".mdpub-settings-icon")!;
      expect(icon.classList.contains("text-slate-400")).toBe(true);
    }

    // Default current-value mini badges
    expect(screen.getByTestId("settings-badge-basic").textContent).toBe("A4");
    expect(
      screen.getByTestId("settings-badge-pageStructure").textContent
    ).toBe("表紙・目次・裏表紙");
    expect(screen.getByTestId("settings-badge-theme").textContent).toBe(
      "Business"
    );
    const confBadge = screen.getByTestId("settings-badge-confidential");
    expect(confBadge.textContent).toBe("なし");
    expect(confBadge.classList.contains("text-slate-300")).toBe(true);
    expect(screen.getByTestId("settings-badge-filename").textContent).toBe(
      "注意喚起 ON"
    );

    // Subgroup headings inside sectionTheme and sectionPageStructure
    const pageStructureSection = detailsList[1];
    const themeSection = detailsList[2];
    expect(
      Array.from(pageStructureSection.querySelectorAll("h4")).map((el) =>
        el.textContent?.trim()
      )
    ).toEqual(["表紙", "目次", "裏表紙", "ロゴ"]);
    expect(
      Array.from(themeSection.querySelectorAll("h4")).map((el) =>
        el.textContent?.trim()
      )
    ).toEqual(["テーマ", "配色", "フォント"]);

    // Badges and confidential active marker update reactively
    rerender(
      <DocumentSettingsDrawer
        {...baseProps}
        skipPrintHeaderFooterNotice={true}
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          page_size: "B5",
          orientation: "landscape",
          theme: "technical",
          confidential_mode: "strict",
          cover: true,
          toc: false,
          back_cover: true,
          logo: "asset:shared_logo_1",
        }}
      />
    );

    expect(screen.getByTestId("settings-badge-basic").textContent).toBe(
      "B5 横"
    );
    expect(
      screen.getByTestId("settings-badge-pageStructure").textContent
    ).toBe("表紙・裏表紙・ロゴ");
    expect(screen.getByTestId("settings-badge-theme").textContent).toBe(
      "Technical"
    );
    const activeConfBadge = screen.getByTestId("settings-badge-confidential");
    expect(activeConfBadge.textContent).toBe("厳格");
    expect(activeConfBadge.classList.contains("text-amber-300")).toBe(true);
    expect(
      activeConfBadge.closest("details")?.getAttribute("data-confidential-active")
    ).toBe("true");
    expect(screen.getByTestId("settings-badge-filename").textContent).toBe(
      "注意スキップ"
    );
  });
});
