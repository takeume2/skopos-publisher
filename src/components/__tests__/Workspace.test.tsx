// @vitest-environment jsdom
import React, { useEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import packageJson from "../../../package.json";
import type { DocumentAssetSummary } from "@/hooks/useIndexedDbStorage";
import type { EditorTransformRequest } from "../EditorPane";

let initialMarkdown = "";
let initialLocale: "ja" | "en" = "ja";
const mockFlushPendingSave = vi.fn(async () => {});

vi.mock("@/hooks/useIndexedDbStorage", () => ({
  useIndexedDbStorage: () => {
    const [markdown, setMarkdown] = useState(initialMarkdown);
    const [prefs, setPrefs] = useState({
      autoUpdate: true,
      showMarginGuides: false,
      isSidebarOpen: false,
      skipPrintHeaderFooterNotice: false,
      layoutMode: "single" as const,
      locale: initialLocale,
    });
    return {
      isLoaded: true,
      activeDocId: "doc-1",
      markdown,
      setMarkdown,
      flushPendingSave: mockFlushPendingSave,
      assets: {},
      saveStatus: "saved" as const,
      prefs,
      updatePrefs: vi.fn(async (partial: Partial<typeof prefs>) => {
        setPrefs((prev) => ({ ...prev, ...partial }));
      }),
      documentList: [],
      sharedAssetList: [],
      docAssetList: [],
      selectDocument: vi.fn(),
      createDocument: vi.fn(),
      deleteDocument: vi.fn(),
      deleteAllDocuments: vi.fn(),
      exportDocumentMarkdown: vi.fn(),
      saveAsset: vi.fn(),
      removeAsset: vi.fn(),
      clearSharedAssets: vi.fn(),
      resetToSample: vi.fn(),
      storageError: null,
      clearStorageError: vi.fn(),
    };
  },
}));

vi.mock("@/lib/preview-sync", () => ({
  buildParentWindowName: vi.fn(() => ""),
  buildPreviewPopoutUrl: vi.fn(() => ""),
  createPreviewSyncChannel: vi.fn(() => null),
  getOrCreatePreviewSessionId: vi.fn(() => "session-1"),
  parsePreviewSyncMessage: vi.fn(() => null),
}));

let capturedOnOpenAbout: (() => void) | undefined;

vi.mock("../TopToolbar", () => ({
  TopToolbar: ({ onOpenAbout }: { onOpenAbout?: () => void }) => {
    capturedOnOpenAbout = onOpenAbout;
    return <div data-testid="top-toolbar" />;
  },
}));

let capturedOnInsertDocAsset: ((asset: DocumentAssetSummary) => void) | undefined;

vi.mock("../DocumentSidebar", () => ({
  DocumentSidebar: ({
    onInsertDocAsset,
  }: {
    onInsertDocAsset?: (asset: DocumentAssetSummary) => void;
  }) => {
    capturedOnInsertDocAsset = onInsertDocAsset;
    return <div data-testid="document-sidebar" />;
  },
}));

vi.mock("../DocumentSettingsDrawer", () => ({
  DocumentSettingsDrawer: () => <div data-testid="settings-drawer" />,
}));

vi.mock("../PagedPreviewPane", () => ({
  PagedPreviewPane: React.forwardRef(function MockPagedPreviewPane() {
    return <div data-testid="paged-preview" />;
  }),
}));

const dispatchedEditRequests: Array<{
  requestId: number;
  userEvent?: string;
  changeCount: number;
}> = [];

vi.mock("../EditorPane", () => ({
  EditorPane: ({
    value,
    onChange,
    editRequest,
  }: {
    value: string;
    onChange: (next: string) => void;
    editRequest?: EditorTransformRequest | null;
  }) => {
    const lastRequestIdRef = useRef<number>(0);
    const undoStackRef = useRef<string[]>([]);

    useEffect(() => {
      if (!editRequest || editRequest.requestId <= lastRequestIdRef.current) {
        return;
      }
      lastRequestIdRef.current = editRequest.requestId;
      const docText = value.replace(/\r\n?/g, "\n");
      const changes = editRequest.computeChanges(docText);
      if (!changes || changes.length === 0) return;

      const sorted = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
      let next = "";
      let cursor = 0;
      for (const ch of sorted) {
        next += docText.slice(cursor, ch.from) + ch.insert;
        cursor = ch.to;
      }
      next += docText.slice(cursor);

      undoStackRef.current.push(docText);
      dispatchedEditRequests.push({
        requestId: editRequest.requestId,
        userEvent: editRequest.userEvent,
        changeCount: changes.length,
      });
      onChange(next);
    }, [editRequest, onChange, value]);

    const handleUndo = () => {
      const prev = undoStackRef.current.pop();
      if (prev !== undefined) {
        onChange(prev);
      }
    };

    return (
      <div>
        <textarea
          aria-label="markdown-editor"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <button type="button" data-testid="editor-undo" onClick={handleUndo}>
          Undo
        </button>
      </div>
    );
  },
}));

import {
  applyBadgeCandidates,
  buildBadgeReplacementChanges,
  detectDocumentBadgeCandidates,
  groupBadgeCandidates,
  resolveBadgeReplacementChanges,
  Workspace,
} from "../Workspace";

describe("badge autoconvert pure helpers", () => {
  it("skips YAML frontmatter while keeping exact body offsets", () => {
    const md = [
      "---",
      "title: Security Report",
      "status: Draft",
      "---",
      "",
      "重大度: **Critical** が見つかりました。",
    ].join("\n");

    const candidates = detectDocumentBadgeCandidates(md);
    expect(candidates).toHaveLength(1);
    expect(md.slice(candidates[0].start, candidates[0].end)).toBe("**Critical**");
    expect(candidates[0].replacement).toBe(":Critical:");
  });

  it("groups candidates by canonical keyword preserving original indices", () => {
    const md = [
      "1件目は **Critical** です。",
      "| 項目 | 重要度 |",
      "| --- | --- |",
      "| A | 高 |",
      "2件目は **CRITICAL** です。",
    ].join("\n");

    const candidates = detectDocumentBadgeCandidates(md);
    const groups = groupBadgeCandidates(candidates);

    expect(groups.map((g) => ({ keyword: g.keyword, count: g.items.length }))).toEqual([
      { keyword: "Critical", count: 2 },
      { keyword: "高", count: 1 },
    ]);
    expect(groups[0].items.map((item) => item.index)).toEqual([0, 2]);
    expect(groups[1].items.map((item) => item.index)).toEqual([1]);
  });

  it("replaces only selected candidates and leaves excluded ones untouched", () => {
    const md = [
      "1件目は **Critical** です。",
      "| 項目 | 重要度 |",
      "| --- | --- |",
      "| A | 高 |",
      "2件目は **Critical** です。",
    ].join("\n");

    const candidates = detectDocumentBadgeCandidates(md);
    const rewritten = applyBadgeCandidates(md, candidates, new Set([0]));

    expect(rewritten).toBe(
      [
        "1件目は **Critical** です。",
        "| 項目 | 重要度 |",
        "| --- | --- |",
        "| A | :高: |",
        "2件目は :Critical: です。",
      ].join("\n")
    );
  });

  it("filters invalid or overlapping candidate ranges defensively", () => {
    const changes = buildBadgeReplacementChanges("abcdef", [
      { start: -1, end: 2, keyword: "a", replacement: ":a:", reason: "bold", snippet: "a" },
      { start: 0, end: 3, keyword: "abc", replacement: ":abc:", reason: "bold", snippet: "abc" },
      { start: 2, end: 5, keyword: "cde", replacement: ":cde:", reason: "bold", snippet: "cde" },
      { start: 4, end: 10, keyword: "ef", replacement: ":ef:", reason: "bold", snippet: "ef" },
    ]);

    expect(changes).toEqual([{ from: 0, to: 3, insert: ":abc:" }]);
  });

  it("resolves replacement changes for LF, CRLF, and stale documents", () => {
    const normalized = "---\ntitle: Test\n---\n\n**Critical**\n";
    const crlf = "---\r\ntitle: Test\r\n---\r\n\r\n**Critical**\r\n";
    const candidates = detectDocumentBadgeCandidates(normalized);
    const changes = buildBadgeReplacementChanges(normalized, candidates);

    const lfResolved = resolveBadgeReplacementChanges(normalized, normalized, changes);
    expect(lfResolved).toEqual(changes);

    const crlfResolved = resolveBadgeReplacementChanges(crlf, normalized, changes);
    expect(crlfResolved).toHaveLength(1);
    expect(crlf.slice(crlfResolved![0].from, crlfResolved![0].to)).toBe("**Critical**");
    expect(crlfResolved![0].insert).toBe(":Critical:");

    expect(
      resolveBadgeReplacementChanges("---\ntitle: Changed\n---\n\n**Critical**\n", normalized, changes)
    ).toBeNull();
  });
});

describe("Workspace badge autoconvert preview UI and apply/undo", () => {
  beforeEach(() => {
    initialLocale = "ja";
    dispatchedEditRequests.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it("groups candidates, defaults all checked, applies all in one undoable edit, and restores on Undo", () => {
    initialMarkdown = [
      "---",
      "title: Assessment",
      "status: Draft",
      "---",
      "",
      "最初の指摘は **Critical** です。",
      "| 項目 | 重要度 |",
      "| --- | --- |",
      "| SQLi | 高 |",
      "次の指摘も **Critical** です。",
    ].join("\n");

    render(<Workspace />);

    fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));

    expect(screen.getByText("Critical（2箇所）")).toBeTruthy();
    expect(screen.getByText("高（1箇所）")).toBeTruthy();

    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes).toHaveLength(3);
    expect(checkboxes.every((cb) => cb.checked)).toBe(true);

    const applyButton = screen.getByRole("button", { name: "すべて適用" });
    fireEvent.click(applyButton);

    const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe(
      [
        "---",
        "title: Assessment",
        "status: Draft",
        "---",
        "",
        "最初の指摘は :Critical: です。",
        "| 項目 | 重要度 |",
        "| --- | --- |",
        "| SQLi | :高: |",
        "次の指摘も :Critical: です。",
      ].join("\n")
    );
    expect(dispatchedEditRequests).toHaveLength(1);
    expect(dispatchedEditRequests[0].userEvent).toBe("badge.autoconvert");
    expect(dispatchedEditRequests[0].changeCount).toBe(3);

    fireEvent.click(screen.getByTestId("editor-undo"));
    expect(editor.value).toBe(initialMarkdown);
  });

  it("does not rewrite candidates unchecked in preview and restores on Undo", () => {
    initialMarkdown = [
      "1件目は **Critical** です。",
      "| 項目 | 重要度 |",
      "| --- | --- |",
      "| XSS | 高 |",
      "2件目は **Critical** です。",
    ].join("\n");

    render(<Workspace />);

    fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));

    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes).toHaveLength(3);
    fireEvent.click(checkboxes[0]);
    expect(checkboxes[0].checked).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "選択した2件を適用" }));

    const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe(
      [
        "1件目は **Critical** です。",
        "| 項目 | 重要度 |",
        "| --- | --- |",
        "| XSS | :高: |",
        "2件目は :Critical: です。",
      ].join("\n")
    );

    fireEvent.click(screen.getByTestId("editor-undo"));
    expect(editor.value).toBe(initialMarkdown);
  });

  it("disables apply button when all candidates are unchecked", () => {
    initialMarkdown = "指摘は **Critical** です。";

    render(<Workspace />);
    fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));

    const checkbox = screen.getByRole("checkbox") as HTMLInputElement;
    fireEvent.click(checkbox);

    const applyButton = screen.getByRole("button", {
      name: "選択した0件を適用",
    }) as HTMLButtonElement;
    expect(applyButton.disabled).toBe(true);
  });

  it("shows an empty message when there are zero candidates", () => {
    initialMarkdown = "通常の本文テキストのみです。";

    render(<Workspace />);
    fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));

    expect(screen.getByText("変換候補は見つかりませんでした。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "すべて適用" })).toBeNull();
  });

  it("applies candidates accurately on CRLF documents normalized by CodeMirror and restores on Undo", () => {
    initialMarkdown = [
      "---",
      "title: Test",
      "status: Draft",
      "---",
      "",
      "**Critical**",
      "| 項目 | 重要度 |",
      "| --- | --- |",
      "| SQLi | 高 |",
      "",
    ].join("\r\n");

    render(<Workspace />);

    fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));

    expect(screen.getByText("Critical（1箇所）")).toBeTruthy();
    expect(screen.getByText("高（1箇所）")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "すべて適用" }));

    const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe(
      [
        "---",
        "title: Test",
        "status: Draft",
        "---",
        "",
        ":Critical:",
        "| 項目 | 重要度 |",
        "| --- | --- |",
        "| SQLi | :高: |",
        "",
      ].join("\n")
    );
    expect(dispatchedEditRequests).toHaveLength(1);
    expect(dispatchedEditRequests[0].changeCount).toBe(2);

    fireEvent.click(screen.getByTestId("editor-undo"));
    expect(editor.value).toBe(initialMarkdown.replace(/\r\n/g, "\n"));
  });

  describe("adversarial QA: composite, security, idempotency, state isolation, and invariants", () => {
    it("applies partial selection on a composite document without altering frontmatter, comments, code, links, or existing badges", () => {
      initialMarkdown = [
        "---",
        "title: Full Audit",
        "status: Draft",
        "---",
        "",
        "# 概要 (Severity: High)",
        "- リンク [ticket](https://example.com/?Severity:Critical&Status:Open) と `**Low**`",
        "- 既存 :Medium: と ::Custom: Open::",
        "<!-- **Critical** Severity: Low -->",
        "| ID | 重要度 | ステータス |",
        "| --- | --- | --- |",
        "| F-01 | Critical | Open |",
        "```ts",
        "const s = '**Critical**';",
        "```",
        "補足: 「修正済み」を確認。",
      ].join("\n");

      render(<Workspace />);
      fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));

      expect(screen.getByText("High（1箇所）")).toBeTruthy();
      expect(screen.getByText("Critical（1箇所）")).toBeTruthy();
      expect(screen.getByText("Open（1箇所）")).toBeTruthy();
      expect(screen.getByText("修正済み（1箇所）")).toBeTruthy();
      expect(screen.getByText("4 / 4件を選択中")).toBeTruthy();

      const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
      expect(checkboxes).toHaveLength(4);
      // 3番目（Open）のみ除外して適用
      fireEvent.click(checkboxes[2]);
      expect(screen.getByText("3 / 4件を選択中")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "選択した3件を適用" }));

      const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
      expect(editor.value).toBe(
        [
          "---",
          "title: Full Audit",
          "status: Draft",
          "---",
          "",
          "# 概要 (Severity: :High:)",
          "- リンク [ticket](https://example.com/?Severity:Critical&Status:Open) と `**Low**`",
          "- 既存 :Medium: と ::Custom: Open::",
          "<!-- **Critical** Severity: Low -->",
          "| ID | 重要度 | ステータス |",
          "| --- | --- | --- |",
          "| F-01 | :Critical: | Open |",
          "```ts",
          "const s = '**Critical**';",
          "```",
          "補足: :修正済み:を確認。",
        ].join("\n")
      );
      expect(dispatchedEditRequests).toHaveLength(1);
      expect(dispatchedEditRequests[0].changeCount).toBe(3);
    });

    it("leaves document untouched on cancel or zero selection and resets checkbox state on reopen", () => {
      initialMarkdown = [
        "1件目は **Critical** です。",
        "2件目は **High** です。",
      ].join("\n");

      render(<Workspace />);
      fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));

      const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
      expect(checkboxes).toHaveLength(2);
      fireEvent.click(checkboxes[0]);
      fireEvent.click(checkboxes[1]);

      const disabledApply = screen.getByRole("button", {
        name: "選択した0件を適用",
      }) as HTMLButtonElement;
      expect(disabledApply.disabled).toBe(true);
      fireEvent.click(disabledApply);
      expect(dispatchedEditRequests).toHaveLength(0);

      fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));

      const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
      expect(editor.value).toBe(initialMarkdown);
      expect(dispatchedEditRequests).toHaveLength(0);
      expect(screen.queryByText("0 / 2件を選択中")).toBeNull();

      // 再オープン時は前回のチェック解除が持ち越されず全選択に戻る
      fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));
      const reopenedCheckboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
      expect(reopenedCheckboxes).toHaveLength(2);
      expect(reopenedCheckboxes.every((cb) => cb.checked)).toBe(true);
      expect(screen.getByText("2 / 2件を選択中")).toBeTruthy();
    });

    it("renders HTML-like and XSS payloads safely as text in modal without DOM injection and preserves them on apply", () => {
      initialMarkdown =
        '<script>alert("xss")</script> <img src=x onerror=alert(1)> Severity: High **Critical**';

      const { container } = render(<Workspace />);
      fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));

      expect(container.querySelectorAll("script")).toHaveLength(0);
      expect(container.querySelectorAll("img")).toHaveLength(0);
      expect(screen.getByText("High（1箇所）")).toBeTruthy();
      expect(screen.getByText("Critical（1箇所）")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "すべて適用" }));

      const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
      expect(editor.value).toBe(
        '<script>alert("xss")</script> <img src=x onerror=alert(1)> Severity: :High: :Critical:'
      );
      expect(dispatchedEditRequests).toHaveLength(1);
      expect(dispatchedEditRequests[0].changeCount).toBe(2);
    });

    it("is idempotent across repeated UI runs: reopening after full apply finds zero candidates", () => {
      initialMarkdown = [
        "Severity: High",
        "| ID | 重要度 |",
        "| --- | --- |",
        "| F-01 | Critical |",
        "状態は「Open」です。",
      ].join("\n");

      render(<Workspace />);
      fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));
      fireEvent.click(screen.getByRole("button", { name: "すべて適用" }));

      const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
      const afterFirstApply = editor.value;
      expect(afterFirstApply).toBe(
        [
          "Severity: :High:",
          "| ID | 重要度 |",
          "| --- | --- |",
          "| F-01 | :Critical: |",
          "状態は:Open:です。",
        ].join("\n")
      );

      fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));
      expect(screen.getByText("変換候補は見つかりませんでした。")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "すべて適用" })).toBeNull();
      expect(editor.value).toBe(afterFirstApply);
    });

    it("retains only unchecked candidates on reopen after partial apply and reaches zero after second apply", () => {
      initialMarkdown = [
        "1行目: **Critical**",
        "2行目: Severity: High",
        "3行目: 「Open」",
      ].join("\n");

      render(<Workspace />);
      fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));

      const firstCheckboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
      expect(firstCheckboxes).toHaveLength(3);
      // 2行目（High）だけチェックを外す
      fireEvent.click(firstCheckboxes[1]);
      fireEvent.click(screen.getByRole("button", { name: "選択した2件を適用" }));

      const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
      expect(editor.value).toBe(
        [
          "1行目: :Critical:",
          "2行目: Severity: High",
          "3行目: :Open:",
        ].join("\n")
      );

      // 再度開くと未変換の High（1箇所）のみが残る
      fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));
      expect(screen.queryByText("Critical（1箇所）")).toBeNull();
      expect(screen.queryByText("Open（1箇所）")).toBeNull();
      expect(screen.getByText("High（1箇所）")).toBeTruthy();
      expect(screen.getByText("1 / 1件を選択中")).toBeTruthy();
      expect(screen.getAllByRole("checkbox")).toHaveLength(1);

      fireEvent.click(screen.getByRole("button", { name: "すべて適用" }));
      expect(editor.value).toBe(
        [
          "1行目: :Critical:",
          "2行目: Severity: :High:",
          "3行目: :Open:",
        ].join("\n")
      );

      // 3回目は0件
      fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));
      expect(screen.getByText("変換候補は見つかりませんでした。")).toBeTruthy();
    });

    it("maintains strict invariant between UI candidate counts and actual dispatched change count (English locale)", () => {
      initialLocale = "en";
      initialMarkdown = [
        "Severity: High, Status: Open",
        "Details: **Critical** and **CRITICAL**",
      ].join("\n");

      render(<Workspace />);
      fireEvent.click(screen.getByRole("button", { name: "Auto-Badge" }));

      expect(screen.getByText("High (1)")).toBeTruthy();
      expect(screen.getByText("Open (1)")).toBeTruthy();
      expect(screen.getByText("Critical (2)")).toBeTruthy();
      expect(screen.getByText("4 / 4 selected")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Apply All" })).toBeTruthy();

      const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
      expect(checkboxes).toHaveLength(4);

      // Uncheck 1 item, then re-check and uncheck 2 items
      fireEvent.click(checkboxes[0]);
      expect(screen.getByText("3 / 4 selected")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Apply Selected (3)" })).toBeTruthy();

      fireEvent.click(checkboxes[3]);
      expect(screen.getByText("2 / 4 selected")).toBeTruthy();
      const applyBtn = screen.getByRole("button", { name: "Apply Selected (2)" });
      fireEvent.click(applyBtn);

      expect(dispatchedEditRequests).toHaveLength(1);
      expect(dispatchedEditRequests[0].changeCount).toBe(2);

      const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
      expect(editor.value).toBe(
        [
          "Severity: High, Status: :Open:",
          "Details: :Critical: and **CRITICAL**",
        ].join("\n")
      );
    });

    it("skips applying safely without corrupting text when document changes while preview modal is open", () => {
      initialMarkdown = "指摘1: **Critical** と **High**";

      render(<Workspace />);
      fireEvent.click(screen.getByRole("button", { name: "自動バッジ化" }));
      expect(screen.getByText("2 / 2件を選択中")).toBeTruthy();

      // モーダルが開いている間にエディタ本文が別内容へ更新された状況を再現
      const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
      const mutated = "先頭に追記した文章\n指摘1: **Critical** と **High**";
      fireEvent.change(editor, { target: { value: mutated } });

      fireEvent.click(screen.getByRole("button", { name: "すべて適用" }));

      // resolveBadgeReplacementChanges が null を返し、オフセットずれで本文を壊さない
      expect(editor.value).toBe(mutated);
      expect(dispatchedEditRequests).toHaveLength(0);
    });
  });

  describe("page lifecycle save flush (#244)", () => {
    it("flushes pending saves on pagehide and beforeunload", () => {
      mockFlushPendingSave.mockClear();
      initialMarkdown = "# Flush test";

      render(<Workspace />);

      window.dispatchEvent(new Event("pagehide"));
      expect(mockFlushPendingSave).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event("beforeunload"));
      expect(mockFlushPendingSave).toHaveBeenCalledTimes(2);
    });
  });

  describe("document asset insertion (#321)", () => {
    beforeEach(() => {
      initialLocale = "ja";
      dispatchedEditRequests.length = 0;
      capturedOnInsertDocAsset = undefined;
    });

    afterEach(() => {
      cleanup();
    });

    it("inserts relative path without rel: prefix for rel: assets and keeps asset: prefix for asset: assets", () => {
      initialMarkdown = "# 見出し";

      render(<Workspace />);
      expect(capturedOnInsertDocAsset).toBeDefined();

      act(() => {
        capturedOnInsertDocAsset?.({
          assetId: "rel:images/photo.png",
          label: "images/photo.png",
          dataUrl: "data:image/png;base64,AAAA",
          bytes: 28,
        });
      });

      const editor = screen.getByLabelText("markdown-editor") as HTMLTextAreaElement;
      expect(editor.value).toContain("![images/photo.png](images/photo.png)");
      expect(editor.value).not.toContain("(rel:images/photo.png)");

      act(() => {
        capturedOnInsertDocAsset?.({
          assetId: "asset:diagram.png",
          label: "diagram.png",
          dataUrl: "data:image/png;base64,BBBB",
          bytes: 28,
        });
      });

      expect(editor.value).toContain("![diagram.png](asset:diagram.png)");
      expect(dispatchedEditRequests.map((r) => r.userEvent)).toEqual([
        "asset.insert",
        "asset.insert",
      ]);
    });
  });

  describe("about modal commit SHA display", () => {
    const originalCommitSha = process.env.NEXT_PUBLIC_COMMIT_SHA;

    beforeEach(() => {
      initialLocale = "ja";
      capturedOnOpenAbout = undefined;
    });

    afterEach(() => {
      cleanup();
      if (originalCommitSha === undefined) {
        delete process.env.NEXT_PUBLIC_COMMIT_SHA;
      } else {
        process.env.NEXT_PUBLIC_COMMIT_SHA = originalCommitSha;
      }
    });

    it("displays version with linked commit SHA when NEXT_PUBLIC_COMMIT_SHA is non-empty", () => {
      process.env.NEXT_PUBLIC_COMMIT_SHA = " 3f76849 ";

      render(<Workspace />);
      expect(capturedOnOpenAbout).toBeDefined();

      act(() => {
        capturedOnOpenAbout?.();
      });

      const commitLink = screen.getByRole("link", { name: "3f76849" });
      expect(commitLink.getAttribute("href")).toBe(
        "https://github.com/takeume2/skopos-publisher/commit/3f76849"
      );
      expect(commitLink.getAttribute("target")).toBe("_blank");
      expect(commitLink.getAttribute("rel")).toBe("noopener noreferrer");
      expect(commitLink.parentElement?.textContent).toBe(
        `v${packageJson.version} (3f76849)`
      );
    });

    it("displays only version without empty parentheses when NEXT_PUBLIC_COMMIT_SHA is unset or blank", () => {
      for (const value of [undefined, "", "   "]) {
        if (value === undefined) {
          delete process.env.NEXT_PUBLIC_COMMIT_SHA;
        } else {
          process.env.NEXT_PUBLIC_COMMIT_SHA = value;
        }

        render(<Workspace />);
        act(() => {
          capturedOnOpenAbout?.();
        });

        const versionBadge = screen.getByText(`v${packageJson.version}`);
        expect(versionBadge.textContent).toBe(`v${packageJson.version}`);
        expect(versionBadge.textContent).not.toContain("(");
        expect(versionBadge.querySelector("a")).toBeNull();
        cleanup();
      }
    });
  });
});
