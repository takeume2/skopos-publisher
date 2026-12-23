import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { clear, get, keys, set } from "idb-keyval";
import {
  formatLocalIsoDate,
  parsePendingDocumentBackup,
  PENDING_DOC_BACKUP_STORAGE_KEY,
  replaceAssetIdReferencesInMarkdown,
  shouldApplyPendingDocumentBackup,
  useIndexedDbStorage,
  validateDocAssetRename,
} from "@/hooks/useIndexedDbStorage";

describe("useIndexedDbStorage", () => {
  const originalLanguage = Object.getOwnPropertyDescriptor(
    window.navigator,
    "language"
  );

  beforeEach(async () => {
    await clear();
    window.localStorage.clear();
    Object.defineProperty(window.navigator, "language", {
      configurable: true,
      value: "ja-JP",
    });
  });

  afterEach(() => {
    if (originalLanguage) {
      Object.defineProperty(window.navigator, "language", originalLanguage);
    }
  });

  it("migrates legacy keys idempotently and separates shared vs doc assets", async () => {
    await set("mdpub:markdown:v1", '---\ntitle: "旧文書"\n---\n\n![img](asset:img_1)');
    await set("mdpub:assets:v1", {
      "asset:logo_1": "data:image/png;base64,LOGO",
      "asset:cover_bg_1": "data:image/png;base64,COVER",
      "asset:img_1": "data:image/png;base64,INLINE",
      "rel:images/pic.png": "data:image/png;base64,REL",
    });

    const { result, unmount } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    expect(result.current.documentList).toHaveLength(1);
    expect(result.current.documentList[0].title).toBe("旧文書");
    expect(result.current.documentList[0].assetCount).toBe(2);
    expect(result.current.sharedAssetList).toHaveLength(2);
    expect(result.current.assets["asset:logo_1"]).toBe(
      "data:image/png;base64,LOGO"
    );
    expect(result.current.assets["asset:img_1"]).toBe(
      "data:image/png;base64,INLINE"
    );

    expect(await get("mdpub:markdown:v1")).toBeUndefined();
    expect(await get("mdpub:assets:v1")).toBeUndefined();
    expect(await get("mdpub:migrated_v2:v1")).toBe(true);

    unmount();

    // 2回目のマウントで重複移行されないこと
    const second = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(second.result.current.isLoaded).toBe(true));
    expect(second.result.current.documentList).toHaveLength(1);
  });

  it("isolates doc assets across documents while sharing shared assets", async () => {
    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const firstDocId = result.current.activeDocId;

    await act(async () => {
      await result.current.saveAsset("asset:logo_1", "data:image/png;base64,SHARED_LOGO");
      await result.current.saveAsset("asset:img_doc1", "data:image/png;base64,DOC1_IMG");
    });

    let secondDocId = "";
    await act(async () => {
      secondDocId = await result.current.createDocument('---\ntitle: "文書2"\n---\n\n# 2');
    });

    expect(result.current.documentList).toHaveLength(2);
    expect(result.current.activeDocId).toBe(secondDocId);
    expect(result.current.assets["asset:logo_1"]).toBe(
      "data:image/png;base64,SHARED_LOGO"
    );
    expect(result.current.assets["asset:img_doc1"]).toBeUndefined();

    await act(async () => {
      await result.current.switchDocument(firstDocId);
    });

    expect(result.current.activeDocId).toBe(firstDocId);
    expect(result.current.assets["asset:img_doc1"]).toBe(
      "data:image/png;base64,DOC1_IMG"
    );
  });

  it("deletes all documents and doc assets while preserving prefs and shared assets", async () => {
    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    await act(async () => {
      await result.current.updatePrefs({ layoutMode: "spread" });
      await result.current.saveAsset("asset:logo_1", "data:image/png;base64,SHARED_LOGO");
      await result.current.saveAsset("asset:img_temp", "data:image/png;base64,TEMP");
      await result.current.createDocument('---\ntitle: "別文書"\n---\n\n# Test');
    });

    expect(result.current.documentList).toHaveLength(2);

    await act(async () => {
      await result.current.deleteAllDocuments();
    });

    expect(result.current.documentList).toHaveLength(1);
    expect(result.current.documentList[0].title).toBe("無題のドキュメント");
    expect(result.current.prefs.layoutMode).toBe("spread");
    expect(result.current.assets["asset:logo_1"]).toBe(
      "data:image/png;base64,SHARED_LOGO"
    );
    expect(result.current.assets["asset:img_temp"]).toBeUndefined();
    expect(await get("mdpub:active_doc_id:v1")).toBe(result.current.activeDocId);
  });

  it("stores multiple shared assets with custom labels and removes metadata on delete", async () => {
    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    await act(async () => {
      await result.current.saveAsset(
        "asset:shared_logo_100",
        "data:image/png;base64,LOGO_A",
        "company-a.png"
      );
      await result.current.saveAsset(
        "asset:shared_logo_200",
        "data:image/png;base64,LOGO_B",
        "company-b.png"
      );
    });

    expect(result.current.sharedAssetList).toHaveLength(2);
    expect(result.current.sharedAssetList.map((a) => a.label)).toEqual([
      "company-a.png",
      "company-b.png",
    ]);

    await act(async () => {
      await result.current.removeAsset("asset:shared_logo_100");
    });

    expect(result.current.sharedAssetList).toHaveLength(1);
    const meta = await get<Record<string, string>>("mdpub:shared_meta:v1");
    expect(meta?.["asset:shared_logo_100"]).toBeUndefined();
    expect(meta?.["asset:shared_logo_200"]).toBe("company-b.png");

    await act(async () => {
      await result.current.clearSharedAssets();
    });
    expect(result.current.sharedAssetList).toHaveLength(0);
    expect(await get("mdpub:shared_meta:v1")).toBeUndefined();
  });

  it("deletes a single active document with its doc_assets and switches to remaining doc", async () => {
    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const firstId = result.current.activeDocId;
    await act(async () => {
      await result.current.saveAsset("asset:logo_1", "data:image/png;base64,SHARED");
      await result.current.saveAsset("asset:img_first", "data:image/png;base64,FIRST_IMG");
    });

    let secondId = "";
    await act(async () => {
      secondId = await result.current.createDocument(
        '---\ntitle: "削除対象"\n---\n\n![img](asset:img_second)'
      );
      await result.current.saveAsset("asset:img_second", "data:image/png;base64,SECOND_IMG");
    });

    expect(result.current.activeDocId).toBe(secondId);

    await act(async () => {
      await result.current.deleteDocument(secondId);
    });

    expect(result.current.documentList).toHaveLength(1);
    expect(result.current.activeDocId).toBe(firstId);
    expect(result.current.assets["asset:logo_1"]).toBe(
      "data:image/png;base64,SHARED"
    );

    const allKeys = await keys();
    expect(
      allKeys.some((k) => String(k).startsWith(`mdpub:doc_asset:${secondId}:`))
    ).toBe(false);
  });

  it("expands inline doc_assets for an inactive document in getExpandedMarkdownForDoc", async () => {
    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const doc1Id = result.current.activeDocId;
    await act(async () => {
      result.current.setMarkdown('---\ntitle: "文書1"\n---\n\n![pic](asset:img_1)');
      await result.current.saveAsset("asset:img_1", "data:image/png;base64,DOC1_DATA");
      await result.current.createDocument('---\ntitle: "文書2"\n---\n\n# 2');
    });

    // 現在アクティブなのは文書2だが、文書1の展開結果を取得できること
    const exported = await result.current.getExpandedMarkdownForDoc(doc1Id);
    expect(exported).not.toBeNull();
    expect(exported?.title).toBe("文書1");
    expect(exported?.content).toContain("![pic](data:image/png;base64,DOC1_DATA)");
  });

  it("preserves unresolved asset: references in getExpandedMarkdownForDoc and batches writes via saveAssetsBatch (#25)", async () => {
    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const docId = result.current.activeDocId;
    await act(async () => {
      result.current.setMarkdown(
        '---\ntitle: "未解決保持"\n---\n\n![missing](asset:missing.png)\n![ok](asset:ok.png)'
      );
      await result.current.saveAssetsBatch({
        "asset:ok.png": "data:image/png;base64,OK_IMG",
        "asset:extra.png": "data:image/png;base64,EXTRA_IMG",
      });
    });

    expect(result.current.assets["asset:ok.png"]).toBe(
      "data:image/png;base64,OK_IMG"
    );
    expect(result.current.assets["asset:extra.png"]).toBe(
      "data:image/png;base64,EXTRA_IMG"
    );

    const exported = await result.current.getExpandedMarkdownForDoc(docId);
    expect(exported?.content).toContain("![missing](asset:missing.png)");
    expect(exported?.content).toContain("![ok](data:image/png;base64,OK_IMG)");
  });

  it("auto-detects English locale for Sri Lanka (en-LK), loads English sample/blank docs, and persists manual locale switch (#71)", async () => {
    Object.defineProperty(window.navigator, "language", {
      configurable: true,
      value: "en-LK",
    });

    const { result, unmount } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    expect(result.current.prefs.locale).toBe("en");
    expect(result.current.markdown).toContain("Next-Gen Cloud Platform");

    await act(async () => {
      await result.current.createDocument();
    });
    expect(result.current.documentList[0].title).toBe("New Document");

    await act(async () => {
      await result.current.deleteAllDocuments();
    });
    expect(result.current.documentList[0].title).toBe("Untitled Document");

    // 手動で日本語へ切り替えた設定が再マウント後も優先維持されること
    await act(async () => {
      await result.current.updatePrefs({ locale: "ja" });
    });
    unmount();

    const remounted = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(remounted.result.current.isLoaded).toBe(true));
    expect(remounted.result.current.prefs.locale).toBe("ja");
  });

  it("formats initial document date using local calendar date rather than UTC (#76)", async () => {
    expect(formatLocalIsoDate(new Date(2026, 0, 5, 0, 30, 0))).toBe("2026-01-05");

    // ローカル日付と UTC (toISOString) が異なる時刻でもローカル日付が優先されること
    const localDate = new Date(2026, 4, 1, 0, 30, 0);
    const toIsoSpy = vi
      .spyOn(Date.prototype, "toISOString")
      .mockReturnValue("2026-04-30T15:30:00.000Z");

    expect(formatLocalIsoDate(localDate)).toBe("2026-05-01");

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(localDate);
      const { result } = renderHook(() => useIndexedDbStorage());
      await waitFor(() => expect(result.current.isLoaded).toBe(true));

      await act(async () => {
        await result.current.createDocument();
      });
      expect(result.current.markdown).toContain('date: "2026-05-01"');

      await act(async () => {
        await result.current.deleteAllDocuments();
      });
      expect(result.current.markdown).toContain('date: "2026-05-01"');
    } finally {
      vi.useRealTimers();
      toIsoSpy.mockRestore();
    }
  });

  it("persists the final edit after 2 or 3 consecutive setMarkdown calls within 500ms and restores it on remount (#225)", async () => {
    const { result, unmount } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const docId = result.current.activeDocId;
    const md1 = '---\ntitle: "連続編集"\npage_size: "B5"\norientation: "portrait"\n---\n\n本文1';
    const md2 = '---\ntitle: "連続編集"\npage_size: "B5"\norientation: "landscape"\n---\n\n本文1';
    const md3 = '---\ntitle: "連続編集"\npage_size: "B5"\norientation: "landscape"\n---\n\n本文2';

    // 2回連続呼び出し（同一バッチ内）後にタイマー発火で最後の変更が保存されること
    act(() => {
      result.current.setMarkdown(md1);
      result.current.setMarkdown(md2);
    });

    await waitFor(
      async () => {
        const stored = await get<{ markdown: string }>(`mdpub:doc:${docId}`);
        expect(stored?.markdown).toBe(md2);
      },
      { timeout: 1500 }
    );
    await waitFor(() => expect(result.current.saveStatus).toBe("saved"));

    // 3回連続呼び出し（500ms以内の連続変更）後に最後の変更が保存されること
    act(() => {
      result.current.setMarkdown(md1);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    act(() => {
      result.current.setMarkdown(md2);
      result.current.setMarkdown(md3);
    });

    await waitFor(
      async () => {
        const stored = await get<{ markdown: string }>(`mdpub:doc:${docId}`);
        expect(stored?.markdown).toBe(md3);
      },
      { timeout: 1500 }
    );
    await waitFor(() => expect(result.current.saveStatus).toBe("saved"));

    // リロード相当の再マウント後も最後の変更が復元されること
    unmount();
    const remounted = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(remounted.result.current.isLoaded).toBe(true));
    expect(remounted.result.current.markdown).toBe(md3);
  });

  it("flushes the final edit from consecutive setMarkdown calls on flushPendingSave and switchDocument (#225)", async () => {
    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const doc1Id = result.current.activeDocId;
    let doc2Id = "";
    await act(async () => {
      doc2Id = await result.current.createDocument('---\ntitle: "文書2"\n---\n\n# 2');
    });

    const edit1 = '---\ntitle: "文書2"\npage_size: "B5"\n---\n\nStep 1';
    const edit2 = '---\ntitle: "文書2"\npage_size: "B5"\norientation: "landscape"\n---\n\nStep 2';
    const edit3 = '---\ntitle: "文書2"\npage_size: "B5"\norientation: "landscape"\n---\n\nStep 3';

    // flushPendingSave() で3回連続変更の最終状態が即時保存されること
    await act(async () => {
      result.current.setMarkdown(edit1);
      result.current.setMarkdown(edit2);
      result.current.setMarkdown(edit3);
      await result.current.flushPendingSave();
    });

    const flushedDoc = await get<{ markdown: string }>(`mdpub:doc:${doc2Id}`);
    expect(flushedDoc?.markdown).toBe(edit3);
    expect(result.current.saveStatus).toBe("saved");

    // switchDocument() による内部フラッシュでも2回連続変更の最終状態が保存されること
    const edit4 = '---\ntitle: "文書2"\npage_size: "A5"\n---\n\nBefore Switch 1';
    const edit5 = '---\ntitle: "文書2"\npage_size: "A5"\norientation: "landscape"\n---\n\nBefore Switch 2';

    await act(async () => {
      result.current.setMarkdown(edit4);
      result.current.setMarkdown(edit5);
      await result.current.switchDocument(doc1Id);
    });

    const savedBeforeSwitch = await get<{ markdown: string }>(`mdpub:doc:${doc2Id}`);
    expect(savedBeforeSwitch?.markdown).toBe(edit5);
    expect(result.current.activeDocId).toBe(doc1Id);
  });

  it("validates pending document backup payloads and decides recovery safely (#244)", () => {
    const validDoc = {
      id: "doc_1",
      title: "テスト",
      markdown: "# Hello",
      updatedAt: 2000,
      assetSizes: { "asset:a": 128 },
    };

    expect(
      parsePendingDocumentBackup(
        JSON.stringify({ docId: "doc_1", doc: validDoc })
      )
    ).toEqual({ docId: "doc_1", doc: validDoc });

    // assetSizes が不正な場合は空オブジェクトへ安全にフォールバック
    expect(
      parsePendingDocumentBackup(
        JSON.stringify({
          docId: "doc_1",
          doc: { ...validDoc, assetSizes: { bad: -1 } },
        })
      )
    ).toEqual({ docId: "doc_1", doc: { ...validDoc, assetSizes: {} } });

    // 不正入力は null を返す
    expect(parsePendingDocumentBackup(null)).toBeNull();
    expect(parsePendingDocumentBackup("{invalid json")).toBeNull();
    expect(
      parsePendingDocumentBackup(
        JSON.stringify({ docId: "doc_1", doc: { ...validDoc, id: "other" } })
      )
    ).toBeNull();
    expect(
      parsePendingDocumentBackup(
        JSON.stringify({ docId: "doc_1", doc: { ...validDoc, updatedAt: null } })
      )
    ).toBeNull();

    // 復元可否の判定
    const backup = { docId: "doc_1", doc: validDoc };
    expect(shouldApplyPendingDocumentBackup(backup, undefined)).toBe(false);
    expect(
      shouldApplyPendingDocumentBackup(backup, {
        ...validDoc,
        updatedAt: 2500,
      })
    ).toBe(false);
    expect(shouldApplyPendingDocumentBackup(backup, { ...validDoc })).toBe(
      false
    );
    expect(
      shouldApplyPendingDocumentBackup(backup, {
        ...validDoc,
        markdown: "# Old",
        updatedAt: 1500,
      })
    ).toBe(true);
    expect(
      shouldApplyPendingDocumentBackup(backup, {
        ...validDoc,
        markdown: "# SameTimestampOld",
        updatedAt: 2000,
      })
    ).toBe(true);
  });

  it("flushes debounced edits immediately on pagehide and visibilitychange(hidden) before 500ms (#244)", async () => {
    const { result, unmount } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const docId = result.current.activeDocId;
    const editedOnPageHide =
      '---\ntitle: "リロード前"\npage_size: "B5"\norientation: "landscape"\n---\n\n直前編集';

    act(() => {
      result.current.setMarkdown(editedOnPageHide);
      window.dispatchEvent(new Event("pagehide"));
    });

    await waitFor(async () => {
      const stored = await get<{ markdown: string }>(`mdpub:doc:${docId}`);
      expect(stored?.markdown).toBe(editedOnPageHide);
    });
    await waitFor(() =>
      expect(
        window.localStorage.getItem(PENDING_DOC_BACKUP_STORAGE_KEY)
      ).toBeNull()
    );

    const editedOnHidden =
      '---\ntitle: "タブ切替前"\npage_size: "A5"\n---\n\nバックグラウンド保存';
    const originalVisibility = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState"
    );
    try {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      act(() => {
        result.current.setMarkdown(editedOnHidden);
        document.dispatchEvent(new Event("visibilitychange"));
      });
    } finally {
      if (originalVisibility) {
        Object.defineProperty(document, "visibilityState", originalVisibility);
      } else {
        delete (document as unknown as Record<string, unknown>).visibilityState;
      }
    }

    await waitFor(async () => {
      const stored = await get<{ markdown: string }>(`mdpub:doc:${docId}`);
      expect(stored?.markdown).toBe(editedOnHidden);
    });

    unmount();
    const remounted = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(remounted.result.current.isLoaded).toBe(true));
    expect(remounted.result.current.markdown).toBe(editedOnHidden);
  });

  it("recovers pending edits from synchronous localStorage backup when IndexedDB write did not complete before reload (#244)", async () => {
    const { result, unmount } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const docId = result.current.activeDocId;
    const savedDoc = await get<{
      id: string;
      title: string;
      markdown: string;
      updatedAt: number;
      assetSizes: Record<string, number>;
    }>(`mdpub:doc:${docId}`);
    expect(savedDoc).toBeDefined();
    unmount();

    // ブラウザ離脱で非同期 IndexedDB 書込みが中断され、同期 localStorage バックアップのみ残った状態を再現
    const recoveredMarkdown =
      '---\ntitle: "同期退避リカバリ"\npage_size: "B5"\n---\n\n500ms未満リロードでも保持';
    const backupPayload = {
      docId,
      doc: {
        ...savedDoc!,
        title: "同期退避リカバリ",
        markdown: recoveredMarkdown,
        updatedAt: savedDoc!.updatedAt + 100,
      },
    };
    window.localStorage.setItem(
      PENDING_DOC_BACKUP_STORAGE_KEY,
      JSON.stringify(backupPayload)
    );

    const remounted = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(remounted.result.current.isLoaded).toBe(true));

    expect(remounted.result.current.markdown).toBe(recoveredMarkdown);
    const persisted = await get<{ markdown: string }>(`mdpub:doc:${docId}`);
    expect(persisted?.markdown).toBe(recoveredMarkdown);
    expect(
      window.localStorage.getItem(PENDING_DOC_BACKUP_STORAGE_KEY)
    ).toBeNull();
  });

  it("triggers beforeunload confirmation only when synchronous backup fails while unsaved changes exist (#244)", async () => {
    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    // 通常時（同期バックアップ成功）: beforeunload ダイアログでブロックしない
    act(() => {
      result.current.setMarkdown('---\ntitle: "通常離脱"\n---\n\n内容A');
    });
    const normalEvent = new Event("beforeunload", { cancelable: true });
    act(() => {
      window.dispatchEvent(normalEvent);
    });
    expect(normalEvent.defaultPrevented).toBe(false);

    // 同期バックアップが例外で失敗する場合のみ beforeunload で確認ダイアログを要求する
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    try {
      act(() => {
        result.current.setMarkdown('---\ntitle: "退避失敗"\n---\n\n内容B');
      });
      const failedBackupEvent = new Event("beforeunload", { cancelable: true });
      act(() => {
        window.dispatchEvent(failedBackupEvent);
      });
      expect(failedBackupEvent.defaultPrevented).toBe(true);
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("clears pending backup when deleting a document so deleted content does not resurrect (#244)", async () => {
    const { result, unmount } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const firstDocId = result.current.activeDocId;
    window.localStorage.setItem(
      PENDING_DOC_BACKUP_STORAGE_KEY,
      JSON.stringify({
        docId: firstDocId,
        doc: {
          id: firstDocId,
          title: "削除予定",
          markdown: "# Should not resurrect",
          updatedAt: Date.now() + 1000,
          assetSizes: {},
        },
      })
    );

    await act(async () => {
      await result.current.deleteDocument(firstDocId);
    });
    expect(
      window.localStorage.getItem(PENDING_DOC_BACKUP_STORAGE_KEY)
    ).toBeNull();

    unmount();
    const remounted = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(remounted.result.current.isLoaded).toBe(true));
    expect(remounted.result.current.markdown).not.toContain(
      "Should not resurrect"
    );
  });

  it("defers title extraction and exact byte size calculation until 500ms save debounce or flushPendingSave (#257)", async () => {
    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const docId = result.current.activeDocId;
    const initialTitle = result.current.documentList[0].title;
    const initialBytes = result.current.documentList[0].markdownBytes;
    const largeBody = "あ".repeat(8000);

    // 連続打鍵中は毎回フロントマター再パース・Blobバイト再計算を行わずキャッシュ値を維持する
    act(() => {
      result.current.setMarkdown('---\ntitle: "編集中タイトル1"\n---\n\nA');
      result.current.setMarkdown(
        `---\ntitle: "確定タイトル"\n---\n\n${largeBody}`
      );
    });

    expect(result.current.documentList[0].title).toBe(initialTitle);
    expect(result.current.documentList[0].markdownBytes).toBe(initialBytes);

    // 未フラッシュ状態でもエクスポート時は最新タイトルを解決できる
    const midExport = await result.current.getExpandedMarkdownForDoc(docId);
    expect(midExport?.title).toBe("確定タイトル");

    // 500ms デバウンス保存後はタイトルと正確なバイトサイズが反映・永続化される
    await waitFor(
      () => {
        expect(result.current.documentList[0].title).toBe("確定タイトル");
        expect(result.current.documentList[0].markdownBytes).toBeGreaterThan(
          initialBytes + 10000
        );
      },
      { timeout: 1500 }
    );
    await waitFor(() => expect(result.current.saveStatus).toBe("saved"));

    const persisted = await get<{ title: string; markdown: string }>(
      `mdpub:doc:${docId}`
    );
    expect(persisted?.title).toBe("確定タイトル");

    // タイトル不変で本文サイズのみ変化した場合も flushPendingSave でバイトサイズが更新される
    const sameTitleCompactMd = '---\ntitle: "確定タイトル"\n---\n\n短文';
    await act(async () => {
      result.current.setMarkdown(sameTitleCompactMd);
      await result.current.flushPendingSave();
    });

    expect(result.current.documentList[0].title).toBe("確定タイトル");
    expect(result.current.documentList[0].markdownBytes).toBeLessThan(2000);
    const flushed = await get<{ title: string; markdown: string }>(
      `mdpub:doc:${docId}`
    );
    expect(flushed?.title).toBe("確定タイトル");
    expect(flushed?.markdown).toBe(sameTitleCompactMd);
  });

  it("ignores legacy filenameTemplate and preflight keys in persisted prefs and does not re-persist them (#263, #264)", async () => {
    await set("mdpub:prefs:v1", {
      locale: "ja",
      autoUpdate: false,
      showMarginGuides: false,
      layoutMode: "spread",
      isSidebarOpen: false,
      filenameTemplate: "{title}",
      skipPrintHeaderFooterNotice: true,
      enablePreflightCheck: false,
      preflightNgWords: "SecretWord",
    });

    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    expect(result.current.storageError).toBeNull();
    expect(result.current.prefs.layoutMode).toBe("spread");
    expect(result.current.prefs.skipPrintHeaderFooterNotice).toBe(true);
    expect("filenameTemplate" in result.current.prefs).toBe(false);
    expect("enablePreflightCheck" in result.current.prefs).toBe(false);
    expect("preflightNgWords" in result.current.prefs).toBe(false);

    await act(async () => {
      await result.current.updatePrefs({ showMarginGuides: true });
    });

    const persistedPrefs = await get<Record<string, unknown>>("mdpub:prefs:v1");
    expect(persistedPrefs?.showMarginGuides).toBe(true);
    expect(persistedPrefs?.skipPrintHeaderFooterNotice).toBe(true);
    expect(persistedPrefs && "filenameTemplate" in persistedPrefs).toBe(false);
    expect(persistedPrefs && "enablePreflightCheck" in persistedPrefs).toBe(false);
    expect(persistedPrefs && "preflightNgWords" in persistedPrefs).toBe(false);
  });

  it("renames a document asset safely in IndexedDB and rejects empty, duplicate, and invalid names (#274)", async () => {
    const { result } = renderHook(() => useIndexedDbStorage());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    const docId = result.current.activeDocId;
    await act(async () => {
      await result.current.saveAssetsBatch({
        "asset:img.png": "data:image/png;base64,IMG_DATA",
        "asset:existing.png": "data:image/png;base64,EXISTING_DATA",
        "rel:images/pic.png": "data:image/png;base64,REL_DATA",
      });
    });

    // Empty / whitespace / prefix-only are rejected
    expect(await result.current.renameAsset("asset:img.png", "")).toEqual({
      ok: false,
      error: "empty",
    });
    expect(await result.current.renameAsset("asset:img.png", "   ")).toEqual({
      ok: false,
      error: "empty",
    });
    expect(await result.current.renameAsset("asset:img.png", "asset:")).toEqual({
      ok: false,
      error: "empty",
    });

    // Duplicate names are rejected
    expect(await result.current.renameAsset("asset:img.png", "existing.png")).toEqual({
      ok: false,
      error: "duplicate",
    });
    expect(await result.current.renameAsset("asset:img.png", "asset:existing.png")).toEqual({
      ok: false,
      error: "duplicate",
    });

    // Invalid characters and reserved shared prefixes are rejected
    expect(validateDocAssetRename("asset:img.png", "bad name.png", ["asset:img.png"])).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(validateDocAssetRename("asset:img.png", "a)b.png", ["asset:img.png"])).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(validateDocAssetRename("asset:img.png", "shared_logo", ["asset:img.png"])).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(validateDocAssetRename("rel:images/pic.png", "../secret.png", ["rel:images/pic.png"])).toEqual({
      ok: false,
      error: "invalid",
    });

    // Valid rename saves under new key and deletes old key
    let renameRes: Awaited<ReturnType<typeof result.current.renameAsset>> | undefined;
    await act(async () => {
      renameRes = await result.current.renameAsset("asset:img.png", "diagram.png");
    });
    expect(renameRes).toEqual({
      ok: true,
      oldAssetId: "asset:img.png",
      newAssetId: "asset:diagram.png",
    });

    expect(await get(`mdpub:doc_asset:${docId}:asset:img.png`)).toBeUndefined();
    expect(await get(`mdpub:doc_asset:${docId}:asset:diagram.png`)).toBe(
      "data:image/png;base64,IMG_DATA"
    );
    expect(result.current.assets["asset:img.png"]).toBeUndefined();
    expect(result.current.assets["asset:diagram.png"]).toBe(
      "data:image/png;base64,IMG_DATA"
    );
    expect(
      result.current.docAssetList.some(
        (a) => a.assetId === "asset:diagram.png" && a.label === "diagram.png"
      )
    ).toBe(true);

    // Valid rel: rename preserves prefix and subpath
    let relRes: Awaited<ReturnType<typeof result.current.renameAsset>> | undefined;
    await act(async () => {
      relRes = await result.current.renameAsset("rel:images/pic.png", "images/hero.png");
    });
    expect(relRes).toEqual({
      ok: true,
      oldAssetId: "rel:images/pic.png",
      newAssetId: "rel:images/hero.png",
    });
    expect(await get(`mdpub:doc_asset:${docId}:rel:images/pic.png`)).toBeUndefined();
    expect(await get(`mdpub:doc_asset:${docId}:rel:images/hero.png`)).toBe(
      "data:image/png;base64,REL_DATA"
    );
  });

  it("replaces exact assetId references in Markdown body and YAML frontmatter without partial-match corruption (#274)", () => {
    const source = [
      "---",
      'title: "asset:img.png"',
      'logo: "asset:img.png"',
      "cover_image: 'asset:img.png'",
      "back_cover_image: asset:img.png # bg",
      "---",
      "",
      "![図1](asset:img.png)",
      '![図2](asset:img.png "タイトル")',
      "![図3](<asset:img.png>)",
      "[リンク](asset:img.png)",
      "![バックアップ](asset:img.png.bak)",
      "![別名](asset:img.png_2)",
      "![asset:img.png](asset:other.png)",
      "本文中の生文字列 asset:img.png は置換しない",
      "",
      "[ref-exact]: asset:img.png",
      "[ref-bak]: asset:img.png.bak",
    ].join("\n");

    const replaced = replaceAssetIdReferencesInMarkdown(
      source,
      "asset:img.png",
      "asset:renamed.png"
    );

    // Frontmatter exact keys replaced, title untouched
    expect(replaced).toContain('title: "asset:img.png"');
    expect(replaced).toContain('logo: "asset:renamed.png"');
    expect(replaced).toContain("cover_image: 'asset:renamed.png'");
    expect(replaced).toContain("back_cover_image: asset:renamed.png # bg");

    // Body exact link/image references replaced
    expect(replaced).toContain("![図1](asset:renamed.png)");
    expect(replaced).toContain('![図2](asset:renamed.png "タイトル")');
    expect(replaced).toContain("![図3](<asset:renamed.png>)");
    expect(replaced).toContain("[リンク](asset:renamed.png)");
    expect(replaced).toContain("[ref-exact]: asset:renamed.png");

    // Partial-match lookalikes and non-link contexts are untouched
    expect(replaced).toContain("![バックアップ](asset:img.png.bak)");
    expect(replaced).toContain("![別名](asset:img.png_2)");
    expect(replaced).toContain("![asset:img.png](asset:other.png)");
    expect(replaced).toContain("本文中の生文字列 asset:img.png は置換しない");
    expect(replaced).toContain("[ref-bak]: asset:img.png.bak");

    // Frontmatter partial-match lookalike is not corrupted
    const fmPartial = '---\nlogo: "asset:img.png.bak"\n---\n\nbody';
    expect(
      replaceAssetIdReferencesInMarkdown(fmPartial, "asset:img.png", "asset:renamed.png")
    ).toBe(fmPartial);

    // rel: asset references (prefixed, relative, ./relative) replace without partial match
    const relSource =
      "---\ncover_image: \"rel:images/a.png\"\n---\n\n![1](rel:images/a.png)\n![2](images/a.png)\n![3](./images/a.png)\n![4](images/a.png.bak)\n";
    const relReplaced = replaceAssetIdReferencesInMarkdown(
      relSource,
      "rel:images/a.png",
      "rel:images/b.png"
    );
    expect(relReplaced).toContain('cover_image: "rel:images/b.png"');
    expect(relReplaced).toContain("![1](rel:images/b.png)");
    expect(relReplaced).toContain("![2](images/b.png)");
    expect(relReplaced).toContain("![3](./images/b.png)");
    expect(relReplaced).toContain("![4](images/a.png.bak)");
  });
});
