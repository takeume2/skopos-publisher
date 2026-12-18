import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { Workspace } from "@/components/Workspace";
import {
  DEFAULT_FILENAME_TEMPLATE,
  formatDateYYYYMMDD,
} from "@/lib/export-filename";

const ORIGINAL_APP_TITLE = "Skopos Publisher — Markdown DTP & PDF Publishing";

let mockMarkdown = "";
let mockFilenameTemplate = DEFAULT_FILENAME_TEMPLATE;
let mockSkipPrintHeaderFooterNotice = true;
let mockEnablePreflightCheck = false;
let mockPreflightNgWords = "";
let latestEditorJumpRequest: { line: number; requestId: number } | null | undefined =
  null;
const mockSetMarkdown = vi.fn((next: string) => {
  mockMarkdown = next;
});

const mockSaveAsset = vi.fn().mockResolvedValue(undefined);
const mockSaveAssetsBatch = vi.fn().mockResolvedValue(undefined);
let mockAssets: Record<string, string> = {};
let mockPreviewUpToDate = true;
let mockPreviewRenderNow = vi.fn(async (): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> => ({
  ok: true,
}));
let latestPreviewProps: {
  onDropFileOnPlaceholder?: (assetKey: string, file: File) => void | Promise<void>;
  onDropFilesOnPreview?: (files: File[]) => void | Promise<void>;
} = {};

vi.mock("@/lib/image-processing", async () => {
  const actual = await vi.importActual<typeof import("@/lib/image-processing")>(
    "@/lib/image-processing"
  );
  return {
    ...actual,
    processUploadedImageFile: vi.fn(async (file: File) => ({
      dataUrl: `data:image/png;base64,MOCK_${file.name}`,
      resized: false,
      originalBytes: file.size || 10,
      finalBytes: 24,
    })),
  };
});

vi.mock("@/hooks/useIndexedDbStorage", () => ({
  useIndexedDbStorage: () => {
    const [markdown, setMarkdownState] = React.useState(mockMarkdown);
    const [assets, setAssetsState] = React.useState<Record<string, string>>(
      mockAssets
    );
    const [filenameTemplate, setFilenameTemplate] = React.useState(
      mockFilenameTemplate
    );
    const [skipPrintHeaderFooterNotice, setSkipPrintHeaderFooterNotice] =
      React.useState(mockSkipPrintHeaderFooterNotice);
    const [enablePreflightCheck, setEnablePreflightCheck] = React.useState(
      mockEnablePreflightCheck
    );
    const [preflightNgWords, setPreflightNgWords] = React.useState(
      mockPreflightNgWords
    );
    const setMarkdown = React.useCallback((next: string) => {
      mockSetMarkdown(next);
      setMarkdownState(next);
    }, []);
    const saveAsset = React.useCallback(async (assetId: string, dataUrl: string) => {
      await mockSaveAsset(assetId, dataUrl);
      setAssetsState((prev) => ({ ...prev, [assetId]: dataUrl }));
    }, []);
    const saveAssetsBatch = React.useCallback(
      async (entries: Record<string, string>) => {
        await mockSaveAssetsBatch(entries);
        setAssetsState((prev) => ({ ...prev, ...entries }));
      },
      []
    );
    const getExpandedMarkdownForDoc = React.useCallback(async () => {
      return { title: "テスト文書", content: markdown };
    }, [markdown]);
    const updatePrefs = React.useCallback(
      async (patch: {
        filenameTemplate?: string;
        skipPrintHeaderFooterNotice?: boolean;
        enablePreflightCheck?: boolean;
        preflightNgWords?: string;
      }) => {
        if (typeof patch.filenameTemplate === "string") {
          setFilenameTemplate(patch.filenameTemplate);
        }
        if (typeof patch.skipPrintHeaderFooterNotice === "boolean") {
          setSkipPrintHeaderFooterNotice(patch.skipPrintHeaderFooterNotice);
        }
        if (typeof patch.enablePreflightCheck === "boolean") {
          setEnablePreflightCheck(patch.enablePreflightCheck);
        }
        if (typeof patch.preflightNgWords === "string") {
          setPreflightNgWords(patch.preflightNgWords);
        }
      },
      []
    );
    return {
      markdown,
      setMarkdown,
      activeDocId: "doc_1",
      documentList: [
        {
          id: "doc_1",
          title: "テスト文書",
          updatedAt: Date.now(),
          markdownBytes: 100,
          assetsBytes: 0,
          totalBytes: 100,
          assetCount: 0,
        },
      ],
      sharedAssetList: [],
      assets,
      saveAsset,
      saveAssetsBatch,
      removeAsset: vi.fn(),
      clearSharedAssets: vi.fn(),
      switchDocument: vi.fn(),
      createDocument: vi.fn(),
      deleteDocument: vi.fn(),
      deleteAllDocuments: vi.fn(),
      getExpandedMarkdownForDoc,
      prefs: {
        autoUpdate: false,
        showMarginGuides: false,
        layoutMode: "single" as const,
        isSidebarOpen: false,
        filenameTemplate,
        skipPrintHeaderFooterNotice,
        enablePreflightCheck,
        preflightNgWords,
      },
      updatePrefs,
      resetToSample: vi.fn(),
      isLoaded: true,
      saveStatus: "saved" as const,
      storageError: null,
      clearStorageError: vi.fn(),
    };
  },
}));

const mockExportMarkdownToDocxBlob = vi.fn(
  async () => new Blob(["docx"], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })
);

vi.mock("@/lib/docx/export-docx", () => ({
  exportMarkdownToDocxBlob: (...args: unknown[]) =>
    mockExportMarkdownToDocxBlob(...args),
}));

vi.mock("@/components/EditorPane", () => ({
  EditorPane: (props: { jumpRequest?: { line: number; requestId: number } | null }) => {
    latestEditorJumpRequest = props.jumpRequest;
    return <div data-testid="mock-editor" />;
  },
}));

vi.mock("@/components/PagedPreviewPane", () => ({
  PagedPreviewPane: (props: {
    ref?: React.Ref<{
      isUpToDate: () => boolean;
      renderNow: () => Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
    }>;
    onDropFileOnPlaceholder?: (assetKey: string, file: File) => void | Promise<void>;
    onDropFilesOnPreview?: (files: File[]) => void | Promise<void>;
  }) => {
    latestPreviewProps = props;
    React.useImperativeHandle(props.ref, () => ({
      isUpToDate: () => mockPreviewUpToDate,
      renderNow: () => mockPreviewRenderNow(),
    }));
    return <div data-testid="mock-preview" />;
  },
}));

describe("Workspace PDF print document.title & export filename handling (#19, #10)", () => {
  beforeEach(() => {
    document.title = ORIGINAL_APP_TITLE;
    mockFilenameTemplate = DEFAULT_FILENAME_TEMPLATE;
    mockSkipPrintHeaderFooterNotice = true;
    mockEnablePreflightCheck = false;
    mockPreflightNgWords = "";
    latestEditorJumpRequest = null;
    mockAssets = {};
    mockPreviewUpToDate = true;
    mockPreviewRenderNow = vi.fn(async () => ({ ok: true }));
    latestPreviewProps = {};
    mockMarkdown = `---\ntitle: "セキュリティ監査報告書\\n2026年度版"\ndate: "2026-11-14"\nconfidential_mode: "strict"\nconfidential_label: "CONFIDENTIAL"\n---\n\n# 概要\n`;
    mockSetMarkdown.mockClear();
    mockSaveAsset.mockClear();
    mockSaveAssetsBatch.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    document.title = ORIGINAL_APP_TITLE;
  });

  it("sets generated filename basename to document.title before window.print and restores original title on afterprint", () => {
    let titleDuringPrint = "";
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {
      // ブラウザと同様に beforeprint が重複発火しても元のタイトルが壊れないことを検証
      window.dispatchEvent(new Event("beforeprint"));
      titleDuringPrint = document.title;
    });

    render(<Workspace />);

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));

    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(titleDuringPrint).toBe(
      "20261114_セキュリティ監査報告書2026年度版_CONFIDENTIAL"
    );
    expect(document.title).toBe(
      "20261114_セキュリティ監査報告書2026年度版_CONFIDENTIAL"
    );

    window.dispatchEvent(new Event("afterprint"));
    expect(document.title).toBe(ORIGINAL_APP_TITLE);
  });

  it("handles browser-initiated printing via beforeprint and afterprint events", () => {
    mockMarkdown = "# 導入ガイドライン\n\n本文";
    const today = formatDateYYYYMMDD(new Date());

    render(<Workspace />);

    expect(document.title).toBe(ORIGINAL_APP_TITLE);

    window.dispatchEvent(new Event("beforeprint"));
    expect(document.title).toBe(`${today}_導入ガイドライン`);

    window.dispatchEvent(new Event("afterprint"));
    expect(document.title).toBe(ORIGINAL_APP_TITLE);
  });

  it("restores original title if window.print throws an error", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(window, "print").mockImplementation(() => {
      throw new Error("print blocked");
    });

    render(<Workspace />);

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(document.title).toBe(ORIGINAL_APP_TITLE);
  });

  it("restores original title on unmount if afterprint never fired", () => {
    vi.spyOn(window, "print").mockImplementation(() => {});

    const { unmount } = render(<Workspace />);

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(document.title).toBe(
      "20261114_セキュリティ監査報告書2026年度版_CONFIDENTIAL"
    );

    unmount();
    expect(document.title).toBe(ORIGINAL_APP_TITLE);
  });

  it("uses imported markdown filename as fallback title when title and headings are missing", async () => {
    mockMarkdown = "初期テキスト";
    const today = formatDateYYYYMMDD(new Date());
    let titleDuringPrint = "";
    vi.spyOn(window, "print").mockImplementation(() => {
      titleDuringPrint = document.title;
    });

    const { container } = render(<Workspace />);

    const fileInput = container.querySelector(
      'input[type="file"][accept=".md,.markdown,.txt"]'
    ) as HTMLInputElement;

    const importedFile = new File(["見出しのないメモ本文のみ"], "quarterly-memo.md", {
      type: "text/markdown",
    });
    Object.defineProperty(importedFile, "text", {
      value: () => Promise.resolve("見出しのないメモ本文のみ"),
    });

    fireEvent.change(fileInput, { target: { files: [importedFile] } });

    await vi.waitFor(() => {
      expect(mockSetMarkdown).toHaveBeenCalledWith("見出しのないメモ本文のみ");
    });

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(titleDuringPrint).toBe(`${today}_quarterly-memo`);

    window.dispatchEvent(new Event("afterprint"));
    expect(document.title).toBe(ORIGINAL_APP_TITLE);
  });

  it("applies the generated filename rule to .md export downloads and reflects template preset changes (#10)", async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURLMock = vi.fn(() => "blob:mock-md");
    const revokeObjectURLMock = vi.fn();

    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURLMock,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURLMock,
      configurable: true,
      writable: true,
    });

    let capturedDownload = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      capturedDownload = this.download;
    });

    try {
      render(<Workspace />);

      // 標準プリセットでの .md 保存
      fireEvent.click(screen.getByRole("button", { name: ".md保存" }));
      await waitFor(() => {
        expect(capturedDownload).toBe(
          "20261114_セキュリティ監査報告書2026年度版_CONFIDENTIAL.md"
        );
      });

      // 設定ドロワーで「タイトルのみ」プリセットへ切り替えて再保存
      fireEvent.click(screen.getByRole("button", { name: /タイトルのみ/ }));
      fireEvent.click(screen.getByRole("button", { name: ".md保存" }));
      await waitFor(() => {
        expect(capturedDownload).toBe("セキュリティ監査報告書2026年度版.md");
      });

      expect(createObjectURLMock).toHaveBeenCalledTimes(2);
      expect(revokeObjectURLMock).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(URL, "createObjectURL", {
        value: originalCreateObjectURL,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        value: originalRevokeObjectURL,
        configurable: true,
        writable: true,
      });
    }
  });

  it('sets closedby="any" on the modal <dialog> for native light-dismiss (#56)', () => {
    const { container } = render(<Workspace />);
    const dialog = container.querySelector("dialog.mdpub-dialog");
    expect(dialog).toBeTruthy();
    expect(dialog?.getAttribute("closedby")).toBe("any");
  });

  it("shows a warning dialog before printing when unresolved asset: images exist, and allows cancel or proceed (#25)", () => {
    mockMarkdown = `---\ntitle: "未解決画像テスト"\ndate: "2026-11-26"\n---\n\n![図1](asset:diagram.png)\n\n![図2](asset:chart.png)\n![図2再掲](asset:chart.png)\n`;
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    render(<Workspace />);

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));

    // 即時印刷せず警告ダイアログを表示
    expect(printSpy).not.toHaveBeenCalled();
    expect(screen.getByText("未解決の画像があります（2件）")).toBeTruthy();
    expect(screen.getByText("diagram.png")).toBeTruthy();
    expect(screen.getByText("chart.png")).toBeTruthy();
    expect(screen.getByText("×2")).toBeTruthy();

    // キャンセルで印刷せず閉じる
    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(printSpy).not.toHaveBeenCalled();
    expect(screen.queryByText("未解決の画像があります（2件）")).toBeNull();

    // 再度押下し「このまま出力」で window.print() を実行
    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    fireEvent.click(screen.getByRole("button", { name: "このまま出力" }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(document.title).toBe("20261126_未解決画像テスト");
  });

  it("restores matched images in bulk on preview drop, lists unmatched filenames, and supports direct placeholder drop (#25)", async () => {
    mockMarkdown = `---\ntitle: "復元テスト"\n---\n\n![図1](asset:fig1.png)\n\n![図2](asset:fig2.png)\n`;

    render(<Workspace />);

    // 文書全体ドロップ: fig1.png のみ一致、unknown.png は不一致
    const matchedFile = new File(["img"], "fig1.png", { type: "image/png" });
    const unmatchedFile = new File(["img"], "unknown.png", { type: "image/png" });
    await latestPreviewProps.onDropFilesOnPreview?.([matchedFile, unmatchedFile]);

    await waitFor(() => {
      expect(mockSaveAssetsBatch).toHaveBeenCalledWith({
        "asset:fig1.png": "data:image/png;base64,MOCK_fig1.png",
      });
    });

    // 不一致ファイル名一覧ダイアログが表示されること
    expect(await screen.findByText("1 件の画像を復元しました")).toBeTruthy();
    expect(screen.getByText("一致しなかったファイル（1件）")).toBeTruthy();
    expect(screen.getByText("unknown.png")).toBeTruthy();

    // プレースホルダ直接ドロップ: ファイル名が異なっても fig2.png キーで登録
    const customFile = new File(["img"], "replacement.png", {
      type: "image/png",
    });
    await latestPreviewProps.onDropFileOnPlaceholder?.(
      "asset:fig2.png",
      customFile
    );

    await waitFor(() => {
      expect(mockSaveAsset).toHaveBeenCalledWith(
        "asset:fig2.png",
        "data:image/png;base64,MOCK_replacement.png"
      );
    });
  });

  it("keeps PagedPreviewPane mounted with screen-hidden class in editor-only mode and temporarily clears inert/aria-hidden during print (#61)", () => {
    let ariaHiddenDuringPrint: string | null = "unset";
    let inertDuringPrint: boolean | null = null;

    const { container } = render(<Workspace />);
    const previewWrapper = container.querySelector(".print-preview-pane") as HTMLElement;
    expect(previewWrapper).toBeTruthy();

    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {
      ariaHiddenDuringPrint = previewWrapper.getAttribute("aria-hidden");
      inertDuringPrint = previewWrapper.hasAttribute("inert");
    });

    // 「エディタのみ」へ切替してもプレビューはアンマウントされず画面非表示クラスで保持される
    fireEvent.click(screen.getByRole("button", { name: "エディタのみ" }));
    expect(screen.getByTestId("mock-preview")).toBeTruthy();
    expect(previewWrapper.classList.contains("print-preview-pane-screen-hidden")).toBe(true);
    expect(previewWrapper.getAttribute("aria-hidden")).toBe("true");
    expect(previewWrapper.hasAttribute("inert")).toBe(true);

    // PDF出力ボタン押下時: 印刷中は aria-hidden / inert が解除され、afterprint で復元される
    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(ariaHiddenDuringPrint).toBeNull();
    expect(inertDuringPrint).toBe(false);

    window.dispatchEvent(new Event("afterprint"));
    expect(previewWrapper.getAttribute("aria-hidden")).toBe("true");
    expect(previewWrapper.hasAttribute("inert")).toBe(true);

    // ブラウザ直接印刷（Ctrl+P: beforeprint / afterprint）でも同様に解除・復元される
    window.dispatchEvent(new Event("beforeprint"));
    expect(previewWrapper.getAttribute("aria-hidden")).toBeNull();
    expect(previewWrapper.hasAttribute("inert")).toBe(false);

    window.dispatchEvent(new Event("afterprint"));
    expect(previewWrapper.getAttribute("aria-hidden")).toBe("true");
    expect(previewWrapper.hasAttribute("inert")).toBe(true);
  });

  it("waits for PagedPreviewPane.renderNow() before window.print() when preview is stale, and surfaces an error dialog on failure (#61)", async () => {
    mockPreviewUpToDate = false;
    let resolveRender!: (val: { ok: boolean; error?: string }) => void;
    mockPreviewRenderNow = vi.fn(
      () =>
        new Promise<{ ok: boolean; error?: string }>((resolve) => {
          resolveRender = resolve;
        })
    );
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    render(<Workspace />);
    fireEvent.click(screen.getByRole("button", { name: "エディタのみ" }));

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(printSpy).not.toHaveBeenCalled();
    expect(mockPreviewRenderNow).toHaveBeenCalledTimes(1);

    const preparingBtn = screen.getByRole("button", { name: "組版準備中..." }) as HTMLButtonElement;
    expect(preparingBtn.disabled).toBe(true);

    resolveRender({ ok: true });
    await waitFor(() => {
      expect(printSpy).toHaveBeenCalledTimes(1);
    });
    expect(
      await screen.findByRole("button", { name: "PDF出力 / 印刷" })
    ).toBeTruthy();

    // 失敗時は印刷せずエラーダイアログを表示する
    mockPreviewRenderNow = vi.fn(async () => ({
      ok: false,
      error: "組版テスト失敗",
    }));
    printSpy.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(await screen.findByText("PDF出力エラー")).toBeTruthy();
    expect(screen.getByText("組版テスト失敗")).toBeTruthy();
    expect(printSpy).not.toHaveBeenCalled();
  });

  it("shows header/footer print notice dialog before printing without requiring a mandatory checkbox, and supports cancel or immediate print (#11)", () => {
    mockSkipPrintHeaderFooterNotice = false;
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    render(<Workspace />);

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(printSpy).not.toHaveBeenCalled();
    expect(
      screen.getByText("印刷前の確認（ヘッダー／フッター設定）")
    ).toBeTruthy();
    expect(screen.getByText("「ヘッダーとフッター」をオフ")).toBeTruthy();
    expect(screen.getByText("「背景のグラフィック」はオン")).toBeTruthy();

    // 必須チェックなしですぐ押せること
    const openPrintBtn = screen.getByRole("button", {
      name: "印刷ダイアログを開く",
    }) as HTMLButtonElement;
    expect(openPrintBtn.disabled).toBe(false);

    // キャンセルで印刷せず閉じる
    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(printSpy).not.toHaveBeenCalled();
    expect(
      screen.queryByText("印刷前の確認（ヘッダー／フッター設定）")
    ).toBeNull();

    // 再度開き「印刷ダイアログを開く」で印刷実行
    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    fireEvent.click(
      screen.getByRole("button", { name: "印刷ダイアログを開く" })
    );
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(document.title).toBe(
      "20261114_セキュリティ監査報告書2026年度版_CONFIDENTIAL"
    );
  });

  it("persists 'do not show again' preference and lets user re-enable the notice from settings drawer (#11)", () => {
    mockSkipPrintHeaderFooterNotice = false;
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    render(<Workspace />);

    // 「次回からこの注意喚起を表示しない」をオンにして印刷
    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    fireEvent.click(screen.getByLabelText("次回からこの注意喚起を表示しない"));
    fireEvent.click(
      screen.getByRole("button", { name: "印刷ダイアログを開く" })
    );
    expect(printSpy).toHaveBeenCalledTimes(1);

    // 2回目は確認ダイアログなしで即印刷される
    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(printSpy).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByText("印刷前の確認（ヘッダー／フッター設定）")
    ).toBeNull();

    // 設定ドロワーから再有効化すると、再びダイアログが表示される
    const settingToggle = screen.getByLabelText(
      "印刷前にヘッダー／フッター無効化の注意喚起を表示する"
    ) as HTMLInputElement;
    expect(settingToggle.checked).toBe(false);
    fireEvent.click(settingToggle);
    expect(settingToggle.checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(printSpy).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText("印刷前の確認（ヘッダー／フッター設定）")
    ).toBeTruthy();
  });

  it("combines unresolved assets warning and browser header/footer notice in a single dialog (#11, #25)", () => {
    mockSkipPrintHeaderFooterNotice = false;
    mockMarkdown = `---\ntitle: "統合確認テスト"\ndate: "2026-11-28"\n---\n\n![図1](asset:diagram.png)\n`;
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    render(<Workspace />);

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(printSpy).not.toHaveBeenCalled();
    expect(screen.getByText("未解決の画像があります（1件）")).toBeTruthy();
    expect(screen.getByText("ブラウザ印刷設定の確認")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "このまま出力" }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(document.title).toBe("20261128_統合確認テスト");
  });

  it("runs preflight checks before printing, displays summary and findings, jumps to line on click, and prints cleanly when no issues remain (#9)", () => {
    mockEnablePreflightCheck = true;
    mockSkipPrintHeaderFooterNotice = true;
    mockPreflightNgWords = "ProjectX";
    mockMarkdown = [
      "---",
      'title: "提案書"',
      'author: "営業部"',
      'date: "2026-11-28"',
      "cover: true",
      'confidential_mode: "strict"',
      'confidential_label: "CONFIDENTIAL"',
      "---",
      "",
      "# 概要",
      "金額は TBD です。",
      "社内コード ProjectX の記載あり。",
    ].join("\n");
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    const { container } = render(<Workspace />);

    // プリフライト警告があるためモーダルが開き、サマリーと2件の検出が表示される
    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(printSpy).not.toHaveBeenCalled();
    expect(
      screen.getByText("出力前プリフライトチェック（2件の確認事項）")
    ).toBeTruthy();
    expect(screen.getByText("表紙: あり")).toBeTruthy();
    expect(screen.getByText("透かし: CONFIDENTIAL")).toBeTruthy();
    expect(screen.getByText("未記入・仮表現「TBD」が残っています。")).toBeTruthy();
    expect(screen.getByText("NG ワード「ProjectX」が含まれています。")).toBeTruthy();

    // 検出行（L11: TBD）をクリックするとモーダルが閉じてエディタへジャンプ要求が飛ぶ
    fireEvent.click(screen.getByText("未記入・仮表現「TBD」が残っています。"));
    expect(latestEditorJumpRequest?.line).toBe(11);
    expect(
      screen.queryByText("出力前プリフライトチェック（2件の確認事項）")
    ).toBeNull();

    // 再度押下し「このまま出力」で印刷へ進める（window.print() 瞬間に dialog は閉じている）
    let dialogOpenDuringPrint: boolean | null = null;
    let dialogHasOpenAttrDuringPrint: boolean | null = null;
    printSpy.mockImplementation(() => {
      const dialogEl = container.querySelector("dialog");
      dialogOpenDuringPrint = dialogEl ? dialogEl.open : null;
      dialogHasOpenAttrDuringPrint = dialogEl
        ? dialogEl.hasAttribute("open")
        : null;
    });
    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    fireEvent.click(screen.getByRole("button", { name: "このまま出力" }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(dialogOpenDuringPrint).toBe(false);
    expect(dialogHasOpenAttrDuringPrint).toBe(false);

    // 設定ドロワーでプリフライトをオフにするとそのまま即印刷される
    fireEvent.click(
      screen.getByLabelText(
        "印刷前にプリフライトチェック（TBD・仮値・NGワード）を実行する"
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(printSpy).toHaveBeenCalledTimes(2);
  });

  it("prints directly without modal when preflight finds zero issues and browser notice is skipped (#9)", () => {
    mockEnablePreflightCheck = true;
    mockSkipPrintHeaderFooterNotice = true;
    mockMarkdown = [
      "---",
      'title: "確定版仕様書"',
      'author: "開発チーム"',
      'date: "2026-11-28"',
      "cover: true",
      "---",
      "",
      "# 概要",
      "確定済みの本文です。",
    ].join("\n");
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    render(<Workspace />);

    fireEvent.click(screen.getByRole("button", { name: "PDF出力 / 印刷" }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/出力前プリフライトチェック/)).toBeNull();
  });

  it("shows TOC field-update completion notice after Word export only when toc is true (#102)", async () => {
    mockExportMarkdownToDocxBlob.mockClear();
    const createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:mock-docx");
    const revokeObjectUrlSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      mockMarkdown = [
        "---",
        'title: "目次あり文書"',
        "toc: true",
        "toc_depth: 2",
        "---",
        "",
        "# 第1章",
        "本文です。",
      ].join("\n");

      render(<Workspace />);
      fireEvent.click(screen.getByRole("button", { name: "Word出力" }));

      await waitFor(() => {
        expect(mockExportMarkdownToDocxBlob).toHaveBeenCalledTimes(1);
      });
      expect(await screen.findByText("Word出力完了")).toBeTruthy();
      expect(
        screen.getByText(/Word で開いてフィールド更新してください/)
      ).toBeTruthy();

      cleanup();
      mockExportMarkdownToDocxBlob.mockClear();

      mockMarkdown = [
        "---",
        'title: "目次なし文書"',
        "toc: false",
        "---",
        "",
        "# 第1章",
        "本文です。",
      ].join("\n");

      render(<Workspace />);
      fireEvent.click(screen.getByRole("button", { name: "Word出力" }));

      await waitFor(() => {
        expect(mockExportMarkdownToDocxBlob).toHaveBeenCalledTimes(1);
      });
      expect(screen.queryByText("Word出力完了")).toBeNull();
      expect(
        screen.queryByText(/Word で開いてフィールド更新してください/)
      ).toBeNull();
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
      anchorClickSpy.mockRestore();
    }
  });
});
