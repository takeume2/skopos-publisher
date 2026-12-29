import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  within,
  waitFor,
} from "@testing-library/react";
import { DocumentSettingsDrawer } from "@/components/DocumentSettingsDrawer";
import { I18nProvider } from "@/components/I18nProvider";
import {
  parseMarkdownDocument,
  updateMarkdownFrontmatter,
} from "@/lib/frontmatter";
import { DEFAULT_FRONTMATTER, type DocumentFrontmatter } from "@/types/document";

const mockProcessUploadedImageFile = vi.fn();

vi.mock("@/lib/image-processing", async () => {
  const actual = await vi.importActual<typeof import("@/lib/image-processing")>(
    "@/lib/image-processing"
  );
  return {
    ...actual,
    processUploadedImageFile: (...args: unknown[]) =>
      mockProcessUploadedImageFile(...args),
  };
});

afterEach(() => {
  cleanup();
  mockProcessUploadedImageFile.mockReset();
  vi.restoreAllMocks();
});

describe("DocumentSettingsDrawer header/footer UI removal and logo migration (#262)", () => {
  it("hides header/footer inputs, variable chips, and headerFooter section in ja and en locales", () => {
    const customFrontmatter: DocumentFrontmatter = {
      ...DEFAULT_FRONTMATTER,
      header_left: "CUSTOM_HL",
      header_right: "CUSTOM_HR",
      footer_left: "CUSTOM_FL",
      footer_right: "CUSTOM_FR",
    };

    const { container, rerender } = render(
      <I18nProvider locale="ja">
        <DocumentSettingsDrawer
          isOpen={true}
          onClose={vi.fn()}
          frontmatter={customFrontmatter}
          assets={{}}
          onChangeFrontmatter={vi.fn()}
          onSaveAsset={vi.fn().mockResolvedValue(undefined)}
          onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
        />
      </I18nProvider>
    );

    expect(
      container.querySelectorAll("details.mdpub-settings-details")
    ).toHaveLength(0);
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    expect(screen.queryByText("ヘッダー・フッター・ロゴ")).toBeNull();
    expect(screen.queryByText("クリックで選択中の欄に挿入:")).toBeNull();
    expect(screen.queryByText("左ヘッダー")).toBeNull();
    expect(screen.queryByText("右ヘッダー")).toBeNull();
    expect(screen.queryByText("左フッター")).toBeNull();
    expect(screen.queryByText("右フッター")).toBeNull();
    expect(screen.queryByDisplayValue("CUSTOM_HL")).toBeNull();
    expect(screen.queryByDisplayValue("CUSTOM_HR")).toBeNull();
    expect(screen.queryByDisplayValue("CUSTOM_FL")).toBeNull();
    expect(screen.queryByDisplayValue("CUSTOM_FR")).toBeNull();
    expect(screen.queryByRole("button", { name: "{page}" })).toBeNull();
    expect(screen.queryByRole("button", { name: "{pages}" })).toBeNull();

    const pageStructureTabJa = screen.getByRole("tab", { name: "構成" });
    fireEvent.click(pageStructureTabJa);
    expect(pageStructureTabJa.getAttribute("aria-selected")).toBe("true");
    const pageStructureJa = screen.getByRole("tabpanel", { name: "構成" });
    expect(
      within(pageStructureJa).getByText("ロゴ画像（ブラウザ内保存）")
    ).toBeTruthy();
    expect(within(pageStructureJa).getByLabelText("ロゴの配置位置")).toBeTruthy();

    rerender(
      <I18nProvider locale="en">
        <DocumentSettingsDrawer
          isOpen={true}
          onClose={vi.fn()}
          frontmatter={customFrontmatter}
          assets={{}}
          onChangeFrontmatter={vi.fn()}
          onSaveAsset={vi.fn().mockResolvedValue(undefined)}
          onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
        />
      </I18nProvider>
    );

    expect(screen.queryByText("Header, Footer & Logo")).toBeNull();
    expect(
      screen.queryByText("Click to insert into the focused field:")
    ).toBeNull();
    expect(screen.queryByText("Header Left")).toBeNull();
    expect(screen.queryByText("Header Right")).toBeNull();
    expect(screen.queryByText("Footer Left")).toBeNull();
    expect(screen.queryByText("Footer Right")).toBeNull();

    const pageStructureTabEn = screen.getByRole("tab", { name: "Pages" });
    expect(pageStructureTabEn.getAttribute("aria-selected")).toBe("true");
    const pageStructureEn = screen.getByRole("tabpanel", { name: "Pages" });
    expect(
      within(pageStructureEn).getByText("Logo Image (Stored locally)")
    ).toBeTruthy();
    expect(within(pageStructureEn).getByLabelText("Logo Position")).toBeTruthy();
  });

  it("supports logo upload via drop, shared-asset selection, preview removal, and logo_position change inside pageStructure", async () => {
    const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
    mockProcessUploadedImageFile.mockResolvedValue({
      dataUrl,
      resized: false,
      originalBytes: 128,
      finalBytes: 128,
    });

    const onChangeFrontmatter = vi.fn();
    const onSaveAsset = vi.fn().mockResolvedValue(undefined);
    const sharedAssets = [
      {
        assetId: "asset:shared_logo_existing",
        label: "corp-logo.png",
        dataUrl,
        bytes: 128,
      },
    ];

    const { rerender } = render(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={{ ...DEFAULT_FRONTMATTER, logo: "" }}
        assets={{}}
        sharedAssets={sharedAssets}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={onSaveAsset}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole("tab", { name: "構成" }));
    const pageStructure = screen.getByRole("tabpanel", { name: "構成" });

    // 1. 共通画像からロゴを選択
    fireEvent.change(
      within(pageStructure).getByLabelText(
        "ロゴ画像（ブラウザ内保存）を共通画像から選択"
      ),
      { target: { value: "asset:shared_logo_existing" } }
    );
    expect(onChangeFrontmatter).toHaveBeenCalledWith(
      expect.objectContaining({ logo: "asset:shared_logo_existing" })
    );

    // 2. D&D でロゴ画像をアップロード
    onChangeFrontmatter.mockClear();
    const dropZone = within(pageStructure).getByRole("button", {
      name: "ロゴ画像（ブラウザ内保存）を選択またはドラッグ＆ドロップ",
    });
    const logoFile = new File(["png"], "new-logo.png", { type: "image/png" });
    fireEvent.drop(dropZone, { dataTransfer: { files: [logoFile] } });

    await waitFor(() => {
      expect(onSaveAsset).toHaveBeenCalledTimes(1);
    });
    const [savedAssetId, savedDataUrl, savedLabel] = onSaveAsset.mock.calls[0];
    expect(savedAssetId).toMatch(/^asset:shared_logo_/);
    expect(savedDataUrl).toBe(dataUrl);
    expect(savedLabel).toBe("new-logo.png");
    expect(onChangeFrontmatter).toHaveBeenCalledWith(
      expect.objectContaining({ logo: savedAssetId })
    );

    // 3. ロゴ設定済み時のプレビュー表示と解除、および配置位置変更
    onChangeFrontmatter.mockClear();
    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          logo: savedAssetId,
          logo_position: "cover-and-header",
        }}
        assets={{ [savedAssetId]: dataUrl }}
        sharedAssets={sharedAssets}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={onSaveAsset}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const previewImg = within(pageStructure).getByAltText(
      "ロゴ画像（ブラウザ内保存）"
    ) as HTMLImageElement;
    expect(previewImg.src).toBe(dataUrl);

    const positionSelect = within(pageStructure).getByLabelText(
      "ロゴの配置位置"
    ) as HTMLSelectElement;
    expect(positionSelect.value).toBe("cover-and-header");
    fireEvent.change(positionSelect, { target: { value: "header-only" } });
    expect(onChangeFrontmatter).toHaveBeenCalledWith(
      expect.objectContaining({ logo_position: "header-only" })
    );

    fireEvent.click(
      within(pageStructure).getByRole("button", {
        name: "ロゴ画像（ブラウザ内保存）をこの文書から解除",
      })
    );
    expect(onChangeFrontmatter).toHaveBeenCalledWith(
      expect.objectContaining({ logo: "" })
    );
  });

  it("preserves YAML header_left/header_right/footer_left/footer_right across drawer logo edits", () => {
    const sourceMd = `---
title: "提案書"
header_left: "Confidential - {title}"
header_right: "{date} v1"
footer_left: "{author} / Dept"
footer_right: "Page {page} of {pages}"
logo_position: "cover-and-header"
---

# 概要
`;
    const parsed = parseMarkdownDocument(sourceMd);
    const onChangeFrontmatter = vi.fn();

    render(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={parsed.frontmatter}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole("tab", { name: "構成" }));
    const pageStructure = screen.getByRole("tabpanel", { name: "構成" });
    fireEvent.change(
      within(pageStructure).getByLabelText("ロゴの配置位置"),
      { target: { value: "cover-only" } }
    );

    const updated = onChangeFrontmatter.mock.calls[0][0] as DocumentFrontmatter;
    expect(updated.logo_position).toBe("cover-only");
    expect(updated.header_left).toBe("Confidential - {title}");
    expect(updated.header_right).toBe("{date} v1");
    expect(updated.footer_left).toBe("{author} / Dept");
    expect(updated.footer_right).toBe("Page {page} of {pages}");

    const serialized = updateMarkdownFrontmatter(parsed.body, updated);
    const reparsed = parseMarkdownDocument(serialized);
    expect(reparsed.frontmatter.logo_position).toBe("cover-only");
    expect(reparsed.frontmatter.header_left).toBe("Confidential - {title}");
    expect(reparsed.frontmatter.header_right).toBe("{date} v1");
    expect(reparsed.frontmatter.footer_left).toBe("{author} / Dept");
    expect(reparsed.frontmatter.footer_right).toBe("Page {page} of {pages}");
  });
});
