// @vitest-environment jsdom
import React, { useEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { EditorTransformRequest } from "../EditorPane";

let initialMarkdown = "";
let initialLocale: "ja" | "en" = "ja";

vi.mock("@/hooks/useIndexedDbStorage", () => ({
  useIndexedDbStorage: () => {
    const [markdown, setMarkdown] = useState(initialMarkdown);
    const [prefs, setPrefs] = useState({
      autoUpdate: true,
      showMarginGuides: false,
      isSidebarOpen: false,
      filenameTemplate: "{title}",
      skipPrintHeaderFooterNotice: false,
      enablePreflightCheck: false,
      preflightNgWords: "",
      layoutMode: "single" as const,
      locale: initialLocale,
    });
    return {
      isLoaded: true,
      activeDocId: "doc-1",
      markdown,
      setMarkdown,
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

vi.mock("../TopToolbar", () => ({
  TopToolbar: () => <div data-testid="top-toolbar" />,
}));

vi.mock("../DocumentSidebar", () => ({
  DocumentSidebar: () => <div data-testid="document-sidebar" />,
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
});
