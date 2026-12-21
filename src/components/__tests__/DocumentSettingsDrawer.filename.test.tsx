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

describe("DocumentSettingsDrawer export section (#10, #263)", () => {
  it("omits filename template controls while keeping print notice and preflight settings intact (#263)", () => {
    const onChangeSkipPrintHeaderFooterNotice = vi.fn();
    const onChangeEnablePreflightCheck = vi.fn();
    const onChangePreflightNgWords = vi.fn();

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
        enablePreflightCheck={true}
        onChangeEnablePreflightCheck={onChangeEnablePreflightCheck}
        preflightNgWords="ProjectX"
        onChangePreflightNgWords={onChangePreflightNgWords}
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

    // 同セクション内の印刷案内・プリフライト設定が正常に動作すること
    const printNoticeToggle = within(exportSection).getByLabelText(
      "印刷前にヘッダー／フッター無効化の注意喚起を表示する"
    ) as HTMLInputElement;
    expect(printNoticeToggle.checked).toBe(true);
    fireEvent.click(printNoticeToggle);
    expect(onChangeSkipPrintHeaderFooterNotice).toHaveBeenCalledWith(true);

    const preflightToggle = within(exportSection).getByLabelText(
      "印刷前にプリフライトチェック（TBD・仮値・NGワード）を実行する"
    ) as HTMLInputElement;
    expect(preflightToggle.checked).toBe(true);
    fireEvent.click(preflightToggle);
    expect(onChangeEnablePreflightCheck).toHaveBeenCalledWith(false);

    const ngWordsInput = within(exportSection).getByLabelText(
      "カスタム NG ワード（改行・カンマ区切り）"
    ) as HTMLTextAreaElement;
    expect(ngWordsInput.value).toBe("ProjectX");
    fireEvent.change(ngWordsInput, { target: { value: "InternalOnly" } });
    expect(onChangePreflightNgWords).toHaveBeenCalledWith("InternalOnly");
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
      (el) => el.querySelector("summary")?.textContent?.trim() ?? ""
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
});
