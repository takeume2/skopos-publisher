import { describe, expect, it } from "vitest";
import {
  detectBadgeCandidates,
  type BadgeCandidate,
} from "../badge-autoconvert";

function applyCandidates(markdown: string, candidates: BadgeCandidate[]): string {
  let out = markdown;
  for (const c of [...candidates].reverse()) {
    out = out.slice(0, c.start) + c.replacement + out.slice(c.end);
  }
  return out;
}

describe("detectBadgeCandidates", () => {
  describe("公式バッジ全種別の検出", () => {
    it("Severity・文書ステータス・Findingsステータスの日英全公式バッジを検出する", () => {
      const allOfficial = [
        "Critical",
        "緊急",
        "High",
        "高",
        "Medium",
        "中",
        "Low",
        "低",
        "Info",
        "参考",
        "Scoping",
        "Active",
        "Draft",
        "Final",
        "Closed",
        "Open",
        "未対応",
        "In Progress",
        "対応中",
        "Awaiting Retest",
        "再テスト待ち",
        "Fixed",
        "修正済み",
        "Partially Fixed",
        "部分的に修正",
        "Risk Accepted",
        "リスク受容",
        "Not Retested",
        "再テスト未実施",
      ];

      const md = [
        "| Keyword |",
        "| --- |",
        ...allOfficial.map((kw) => `| ${kw} |`),
      ].join("\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates).toHaveLength(allOfficial.length);
      expect(candidates.map((c) => c.keyword)).toEqual(allOfficial);
      expect(candidates.map((c) => c.replacement)).toEqual(
        allOfficial.map((kw) => `:${kw}:`),
      );
      expect(candidates.every((c) => c.reason === "cell")).toBe(true);
    });

    it("大文字表記の英語キーワードは正規バッジ記法に変換候補とする", () => {
      const md = [
        "| CRITICAL | IN PROGRESS |",
        "Severity: HIGH",
        "**FIXED**",
        "「RISK ACCEPTED」",
      ].join("\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
        ["CRITICAL", ":Critical:", "cell"],
        ["IN PROGRESS", ":In Progress:", "cell"],
        ["HIGH", ":High:", "label"],
        ["FIXED", ":Fixed:", "bold"],
        ["RISK ACCEPTED", ":Risk Accepted:", "quote"],
      ]);
    });
  });

  describe("判定条件: cell（表のセル単独）", () => {
    it("GFMテーブルのセル単独キーワードを検出し、非単独セルは除外する", () => {
      const md = [
        "| ID | 重要度 | ステータス | 備考 |",
        "| --- | --- | --- | --- |",
        "| F-01 | Critical | Open | Critical issue |",
        "| F-02 | 高 | 修正済み | 高（要確認） |",
      ].join("\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
        ["Critical", ":Critical:", "cell"],
        ["Open", ":Open:", "cell"],
        ["高", ":高:", "cell"],
        ["修正済み", ":修正済み:", "cell"],
      ]);

      expect(applyCandidates(md, candidates)).toBe(
        [
          "| ID | 重要度 | ステータス | 備考 |",
          "| --- | --- | --- | --- |",
          "| F-01 | :Critical: | :Open: | Critical issue |",
          "| F-02 | :高: | :修正済み: | 高（要確認） |",
        ].join("\n"),
      );
    });

    it("外枠パイプなしのGFMテーブルや引用内テーブル、同行に既存バッジ・インラインコードがある行も検出する", () => {
      const md = [
        "ID | Severity | Status",
        "--- | --- | ---",
        "`F-01` | :High: | Open",
        "F-02 | Low | Fixed",
        "",
        "> | F-03 | Medium |",
        "| foo \\| High | Draft |",
      ].join("\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates.map((c) => [c.keyword, c.reason])).toEqual([
        ["Open", "cell"],
        ["Low", "cell"],
        ["Fixed", "cell"],
        ["Medium", "cell"],
        ["Draft", "cell"],
      ]);
    });
  });

  describe("判定条件: label（ラベル後）", () => {
    it("日英ラベルと半角/全角コロン・太字ラベル後のキーワードを検出する", () => {
      const md = [
        "Severity: High",
        "Status: Fixed",
        "重要度：緊急",
        "深刻度：高",
        "ステータス：修正済み",
        "- **Severity**: Critical (CVSS 9.8)",
        "- **重要度：** 中（確認中）",
        "Severity: Low, Status: In Progress",
        "重要度：低 / ステータス：未対応",
        "Document Status: Final",
      ].join("\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
        ["High", ":High:", "label"],
        ["Fixed", ":Fixed:", "label"],
        ["緊急", ":緊急:", "label"],
        ["高", ":高:", "label"],
        ["修正済み", ":修正済み:", "label"],
        ["Critical", ":Critical:", "label"],
        ["中", ":中:", "label"],
        ["Low", ":Low:", "label"],
        ["In Progress", ":In Progress:", "label"],
        ["低", ":低:", "label"],
        ["未対応", ":未対応:", "label"],
        ["Final", ":Final:", "label"],
      ]);

      expect(applyCandidates(md, candidates)).toContain(
        "- **Severity**: :Critical: (CVSS 9.8)",
      );
      expect(applyCandidates(md, candidates)).toContain(
        "重要度：:低: / ステータス：:未対応:",
      );
    });

    it("ラベル後でも後続文字と結合して別語になる場合は候補にしない", () => {
      const md = [
        "Severity: Higher",
        "Status: Opened",
        "Status: Fixed-point",
        "深刻度：高い",
        "深刻度：高度",
        "重要度：中程度",
        "重要度：緊急対応が必要",
      ].join("\n");

      expect(detectBadgeCandidates(md)).toEqual([]);
    });
  });

  describe("判定条件: bold（太字単独）と quote（カギ括弧単独）", () => {
    it("太字単独およびカギ括弧単独のキーワードを検出し、装飾ごと置換範囲に含める", () => {
      const md =
        "重要度は **Critical**、ステータスは「修正済み」かつ **In Progress**、対象は「緊急」である。";

      const candidates = detectBadgeCandidates(md);
      expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
        ["Critical", ":Critical:", "bold"],
        ["修正済み", ":修正済み:", "quote"],
        ["In Progress", ":In Progress:", "bold"],
        ["緊急", ":緊急:", "quote"],
      ]);

      expect(applyCandidates(md, candidates)).toBe(
        "重要度は :Critical:、ステータスは:修正済み:かつ :In Progress:、対象は:緊急:である。",
      );
    });

    it("太字・カギ括弧内に他語が含まれる場合や三重アスタリスクは候補にしない", () => {
      const md = [
        "**Critical vulnerability**",
        "***Critical***",
        "「Criticalな問題」",
        "「High Risk」",
      ].join("\n");

      expect(detectBadgeCandidates(md)).toEqual([]);
    });
  });

  describe("判定条件: bracket（角括弧・墨付き括弧）", () => {
    const allOfficial = [
      "Critical",
      "緊急",
      "High",
      "高",
      "Medium",
      "中",
      "Low",
      "低",
      "Info",
      "参考",
      "Scoping",
      "Active",
      "Draft",
      "Final",
      "Closed",
      "Open",
      "未対応",
      "In Progress",
      "対応中",
      "Awaiting Retest",
      "再テスト待ち",
      "Fixed",
      "修正済み",
      "Partially Fixed",
      "部分的に修正",
      "Risk Accepted",
      "リスク受容",
      "Not Retested",
      "再テスト未実施",
    ];

    it("[...] 内の公式バッジ29語（高・中・低 含む）を bracket として検出し括弧ごと置換する", () => {
      const md = allOfficial.map((kw) => `- [${kw}] 確認項目`).join("\n");
      const candidates = detectBadgeCandidates(md);

      expect(candidates).toHaveLength(allOfficial.length);
      expect(candidates.map((c) => c.keyword)).toEqual(allOfficial);
      expect(candidates.map((c) => c.replacement)).toEqual(
        allOfficial.map((kw) => `:${kw}:`),
      );
      expect(candidates.every((c) => c.reason === "bracket")).toBe(true);
      expect(applyCandidates(md, candidates)).toBe(
        allOfficial.map((kw) => `- :${kw}: 確認項目`).join("\n"),
      );
    });

    it("【...】 内の公式バッジ29語（高・中・低 含む）を bracket として検出し括弧ごと置換する", () => {
      const md = allOfficial.map((kw) => `【${kw}】確認項目`).join("\n");
      const candidates = detectBadgeCandidates(md);

      expect(candidates).toHaveLength(allOfficial.length);
      expect(candidates.map((c) => c.keyword)).toEqual(allOfficial);
      expect(candidates.map((c) => c.replacement)).toEqual(
        allOfficial.map((kw) => `:${kw}:`),
      );
      expect(candidates.every((c) => c.reason === "bracket")).toBe(true);
      expect(applyCandidates(md, candidates)).toBe(
        allOfficial.map((kw) => `:${kw}:確認項目`).join("\n"),
      );
    });

    it("大文字表記の英語正規化・連続墨付き括弧・括弧後ろの注記・CRLFオフセットを正しく処理する", () => {
      const md = [
        "[CRITICAL] (CVSS 9.8) / [IN PROGRESS]（対応中）",
        "【高】【未対応】認証バイパス",
        "【PARTIALLY FIXED】および [Risk Accepted] [Low]",
        "エスケープされたバックスラッシュ直後の \\\\[High]",
      ].join("\r\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
        ["CRITICAL", ":Critical:", "bracket"],
        ["IN PROGRESS", ":In Progress:", "bracket"],
        ["高", ":高:", "bracket"],
        ["未対応", ":未対応:", "bracket"],
        ["PARTIALLY FIXED", ":Partially Fixed:", "bracket"],
        ["Risk Accepted", ":Risk Accepted:", "bracket"],
        ["Low", ":Low:", "bracket"],
        ["High", ":High:", "bracket"],
      ]);

      expect(applyCandidates(md, candidates)).toBe(
        [
          ":Critical: (CVSS 9.8) / :In Progress:（対応中）",
          ":高::未対応:認証バイパス",
          ":Partially Fixed:および :Risk Accepted: :Low:",
          "エスケープされたバックスラッシュ直後の \\\\:High:",
        ].join("\r\n"),
      );
    });

    it("リンク・画像・参照リンク・参照定義・二重括弧・エスケープ・小文字始まり・非公式語を誤検出しない", () => {
      const md = [
        "[Critical](https://example.com)",
        "![Critical](img.png)",
        "![High][ref]",
        "![Low]",
        "[Critical][ref]",
        "[Critical][]",
        "[詳細][Critical]",
        "[Critical]: https://example.com",
        "  [High]: https://example.com",
        "[[Critical]]",
        "[[高]]",
        "【【Critical】】",
        "【【高】】",
        "\\[Critical\\]",
        "\\[High]",
        "\\【高】",
        "[open] [critical] [in progress] 【open】 【high】",
        "[Custom] 【任意語】 [Critical issue] 【高リスク】 [Critical】 【Critical]",
      ].join("\n");

      expect(detectBadgeCandidates(md)).toEqual([]);
    });

    it("既存の除外範囲（フロントマター・コード・HTMLコメント・URL・既存バッジ）内の括弧表記を誤検出しない", () => {
      const md = [
        "---",
        'title: "[Critical] 【高】"',
        "---",
        "",
        "```markdown",
        "[Critical] 【未対応】",
        "```",
        "",
        "~~~",
        "[High] 【中】",
        "~~~",
        "",
        "インラインコード `[Critical]` と `【高】`",
        "<!-- [Critical] 【未対応】 -->",
        "素URL https://example.com/[Critical] とリンク [詳細](https://example.com/【高】)",
        "既存バッジ [:Critical:] 【:高:】 ::[Critical]:: ::【未対応】::",
        "本文の [High] と 【修正済み】 のみ検出。",
      ].join("\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
        ["High", ":High:", "bracket"],
        ["修正済み", ":修正済み:", "bracket"],
      ]);

      const applied = applyCandidates(md, candidates);
      expect(applied).toContain("本文の :High: と :修正済み: のみ検出。");
      expect(detectBadgeCandidates(applied)).toEqual([]);
    });

    it("既存4種別（cell/label/bold/quote）と bracket が混在する文書で共存し再検出時に冪等である", () => {
      const md = [
        "| F-01 | Critical | [高] | 【未対応】 |",
        "Severity: High / Status: [In Progress] / 状況：【対応中】",
        "**Fixed** と「緊急」と [Low] と 【参考】",
      ].join("\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
        ["Critical", ":Critical:", "cell"],
        ["高", ":高:", "bracket"],
        ["未対応", ":未対応:", "bracket"],
        ["High", ":High:", "label"],
        ["In Progress", ":In Progress:", "bracket"],
        ["対応中", ":対応中:", "bracket"],
        ["Fixed", ":Fixed:", "bold"],
        ["緊急", ":緊急:", "quote"],
        ["Low", ":Low:", "bracket"],
        ["参考", ":参考:", "bracket"],
      ]);

      const applied = applyCandidates(md, candidates);
      expect(applied).toBe(
        [
          "| F-01 | :Critical: | :高: | :未対応: |",
          "Severity: :High: / Status: :In Progress: / 状況：:対応中:",
          ":Fixed: と:緊急:と :Low: と :参考:",
        ].join("\n"),
      );
      expect(detectBadgeCandidates(applied)).toEqual([]);
    });
  });

  describe("日本語「高」「中」「低」の制限ルール", () => {
    it("表セル単独とラベル後のみ候補になり、太字・カギ括弧では候補にならない", () => {
      const md = [
        "| 高 | 中 | 低 |",
        "深刻度：高",
        "重要度：中",
        "リスク：低",
        "評価は **高**、**中**、**低** のいずれか。",
        "区分は「高」「中」「低」とする。",
        "ただし **緊急** や「参考」は候補になる。",
      ].join("\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates.map((c) => [c.keyword, c.reason])).toEqual([
        ["高", "cell"],
        ["中", "cell"],
        ["低", "cell"],
        ["高", "label"],
        ["中", "label"],
        ["低", "label"],
        ["緊急", "bold"],
        ["参考", "quote"],
      ]);
    });
  });

  describe("候補にならないケース", () => {
    it("文中の素の単語（形容詞用法・通常文脈）は候補にしない", () => {
      const md = [
        "The project is at a critical stage.",
        "The project is at a Critical stage.",
        "High impact issue remains Open for review.",
        "Draft the report before the meeting is Closed.",
        "重要度が高い問題であり修正済みの対象とは異なる。",
        "High | Low",
      ].join("\n");

      expect(detectBadgeCandidates(md)).toEqual([]);
    });

    it("小文字始まりの英語キーワードはいずれの条件でも候補にしない", () => {
      const md = [
        "| critical | high | in progress |",
        "Severity: high",
        "Status: fixed",
        "Status: in progress",
        "**critical** **fixed**",
        "「critical」「open」「partially fixed」",
      ].join("\n");

      expect(detectBadgeCandidates(md)).toEqual([]);
    });

    it("コードブロック（バッククォート/チルダ）およびインラインコード内は候補にしない", () => {
      const md = [
        "```markdown",
        "| Critical |",
        "Severity: High",
        "**Critical**",
        "「Fixed」",
        "```",
        "",
        "~~~",
        "重要度：緊急",
        "~~~",
        "",
        "インラインコード `**Critical**` と `` `Severity: High` `` と `「Open」` は除外。",
        "閉じないバッククォート ` の後ろにある **High** は検出される。",
      ].join("\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates.map((c) => [c.keyword, c.reason])).toEqual([
        ["High", "bold"],
      ]);
    });

    it("既にバッジ記法になっている箇所および汎用バッジは候補にしない", () => {
      const md = [
        "| :Critical: | :高: | ::Custom:: |",
        "Severity: :High:",
        "重要度：:緊急:",
        "**:Critical:**",
        "「:Fixed:」",
        "::Critical::",
        "::Severity: High::",
        "::任意文字列::",
      ].join("\n");

      expect(detectBadgeCandidates(md)).toEqual([]);
    });
  });

  describe("返却値の構造・オフセット・スニペット・境界入力", () => {
    it("CRLF改行でも開始・終了オフセットが正確で、スニペットは1行に収まる", () => {
      const longPrefix = "あ".repeat(60);
      const longSuffix = "い".repeat(60);
      const md = [
        "Severity: High",
        `${longPrefix}**Critical**${longSuffix}`,
      ].join("\r\n");

      const candidates = detectBadgeCandidates(md);
      expect(candidates).toHaveLength(2);

      expect(md.slice(candidates[0].start, candidates[0].end)).toBe("High");
      expect(candidates[0].snippet).toBe("Severity: High");

      expect(md.slice(candidates[1].start, candidates[1].end)).toBe("**Critical**");
      expect(candidates[1].snippet).toContain("**Critical**");
      expect(candidates[1].snippet.startsWith("…")).toBe(true);
      expect(candidates[1].snippet.endsWith("…")).toBe(true);
      expect(candidates[1].snippet).not.toMatch(/[\r\n]/);

      expect(applyCandidates(md, candidates)).toBe(
        ["Severity: :High:", `${longPrefix}:Critical:${longSuffix}`].join("\r\n"),
      );
    });

    it("空文字列や空白のみの場合は空配列を返す", () => {
      expect(detectBadgeCandidates("")).toEqual([]);
      expect(detectBadgeCandidates("   \n\t\n")).toEqual([]);
    });
  });

  describe("敵対的テスト: 複合・境界・除外・セキュリティ・冪等性・不変条件", () => {
    describe("複合・相互作用", () => {
      it("フロントマター・見出し・箇条書き・表・コードブロック・HTMLコメント・リンク・既存バッジ混在文書で対象のみ正確に置換し他を1文字も壊さない", () => {
        const md = [
          "---",
          "title: Pentest Report",
          "status: Draft",
          "severity: High",
          "---",
          "",
          "# 診断サマリ (Severity: Critical)",
          "",
          "- **Status**: In Progress（担当確認中）",
          "- 既存バッジ :High: と ::Custom: Open:: は維持",
          "- 参考リンク: [詳細](https://example.com/issues?Severity:High&Status:Open) と `Severity: Low`",
          "",
          "<!--",
          "Severity: High",
          "**Critical**",
          "| Open | Fixed |",
          "-->",
          "",
          "| ID | 重要度 | ステータス | 参照 |",
          "| --- | --- | --- | --- |",
          "| F-01 | 高 | Open | [Ticket](https://example.com/**Critical**) |",
          "| F-02 | :Low: | 修正済み | <!-- Status: Draft --> |",
          "",
          "```yaml",
          "Severity: Critical",
          "| High |",
          "```",
          "",
          "総評として **Partially Fixed** かつ「再テスト待ち」が残存する。",
        ].join("\n");

        const candidates = detectBadgeCandidates(md);
        expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
          ["Critical", ":Critical:", "label"],
          ["In Progress", ":In Progress:", "label"],
          ["高", ":高:", "cell"],
          ["Open", ":Open:", "cell"],
          ["修正済み", ":修正済み:", "cell"],
          ["Partially Fixed", ":Partially Fixed:", "bold"],
          ["再テスト待ち", ":再テスト待ち:", "quote"],
        ]);

        // 部分選択（偶数インデックスのみ適用）しても対象外と未選択が1文字も壊れない
        const partial = candidates.filter((_, idx) => idx % 2 === 0);
        const rewritten = applyCandidates(md, partial);
        expect(rewritten).toBe(
          [
            "---",
            "title: Pentest Report",
            "status: Draft",
            "severity: High",
            "---",
            "",
            "# 診断サマリ (Severity: :Critical:)",
            "",
            "- **Status**: In Progress（担当確認中）",
            "- 既存バッジ :High: と ::Custom: Open:: は維持",
            "- 参考リンク: [詳細](https://example.com/issues?Severity:High&Status:Open) と `Severity: Low`",
            "",
            "<!--",
            "Severity: High",
            "**Critical**",
            "| Open | Fixed |",
            "-->",
            "",
            "| ID | 重要度 | ステータス | 参照 |",
            "| --- | --- | --- | --- |",
            "| F-01 | :高: | Open | [Ticket](https://example.com/**Critical**) |",
            "| F-02 | :Low: | :修正済み: | <!-- Status: Draft --> |",
            "",
            "```yaml",
            "Severity: Critical",
            "| High |",
            "```",
            "",
            "総評として **Partially Fixed** かつ:再テスト待ち:が残存する。",
          ].join("\n"),
        );
      });

      it("同一行にインラインコード・HTMLコメント・リンクURL・既存バッジ・複数ルール競合セルが混在しても優先順位通りに非破壊検出する", () => {
        const md = [
          "| 項目 | 値 | 装飾 | 参照 |",
          "| --- | --- | --- | --- |",
          "| `Critical` | **Critical** | 「Open」 | [link](https://ex.com/?Severity:High) <!-- **Low** --> :Fixed: |",
          "| Severity: High | Risk Accepted | 備考 | `<!--` **Medium** `-->` |",
        ].join("\n");

        const candidates = detectBadgeCandidates(md);
        expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
          ["Critical", ":Critical:", "bold"],
          ["Open", ":Open:", "quote"],
          ["High", ":High:", "label"],
          ["Risk Accepted", ":Risk Accepted:", "cell"],
          ["Medium", ":Medium:", "bold"],
        ]);

        for (const c of candidates) {
          const raw = md.slice(c.start, c.end);
          expect(raw).toContain(c.keyword);
        }

        expect(applyCandidates(md, candidates)).toBe(
          [
            "| 項目 | 値 | 装飾 | 参照 |",
            "| --- | --- | --- | --- |",
            "| `Critical` | :Critical: | :Open: | [link](https://ex.com/?Severity:High) <!-- **Low** --> :Fixed: |",
            "| Severity: :High: | :Risk Accepted: | 備考 | `<!--` :Medium: `-->` |",
          ].join("\n"),
        );
      });
    });

    describe("境界値・極端入力", () => {
      it("文書先頭・文書末尾・行頭・行末および同一行内の複数連続候補をオフセットずれなく検出・置換する", () => {
        const md = [
          "**Critical**「Open」Severity: High Status: Fixed",
          "「緊急」**Low**",
          "Status: Closed",
        ].join("\n");

        const candidates = detectBadgeCandidates(md);
        expect(candidates.map((c) => [c.start, c.end, md.slice(c.start, c.end), c.replacement, c.reason])).toEqual([
          [0, 12, "**Critical**", ":Critical:", "bold"],
          [12, 18, "「Open」", ":Open:", "quote"],
          [28, 32, "High", ":High:", "label"],
          [41, 46, "Fixed", ":Fixed:", "label"],
          [47, 51, "「緊急」", ":緊急:", "quote"],
          [51, 58, "**Low**", ":Low:", "bold"],
          [67, 73, "Closed", ":Closed:", "label"],
        ]);

        expect(applyCandidates(md, candidates)).toBe(
          [
            ":Critical::Open:Severity: :High: Status: :Fixed:",
            ":緊急::Low:",
            "Status: :Closed:",
          ].join("\n"),
        );
      });

      it("テーブルセル内の前後空白・タブを保持し、記号付き非単独セルや曖昧日本語の装飾セルを誤変換しない（CRLF混在含む）", () => {
        const md = [
          "| A | B | C | D | E |",
          "| --- | --- | --- | --- | --- |",
          "|   Critical   | \tHigh\t | (Critical) | Critical! | 「高」 |",
          "| **高** | **中** | **低** |   部分的に修正   | High? |",
        ].join("\r\n");

        const candidates = detectBadgeCandidates(md);
        expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
          ["Critical", ":Critical:", "cell"],
          ["High", ":High:", "cell"],
          ["部分的に修正", ":部分的に修正:", "cell"],
        ]);

        expect(applyCandidates(md, candidates)).toBe(
          [
            "| A | B | C | D | E |",
            "| --- | --- | --- | --- | --- |",
            "|   :Critical:   | \t:High:\t | (Critical) | Critical! | 「高」 |",
            "| **高** | **中** | **低** |   :部分的に修正:   | High? |",
          ].join("\r\n"),
        );
      });

      it("大文字・小文字混在表記と全角記号・全角スペース境界を仕様通りに処理する", () => {
        const md = [
          "| CrItIcAl | cRitical | In progress | in Progress |",
          "Severity: PARTIALLY FIXED",
          "Severity:　High",
          "重要度：　高",
          "重要度：高",
          "**Not retested** **not Retested**",
        ].join("\n");

        const candidates = detectBadgeCandidates(md);
        expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
          ["CrItIcAl", ":Critical:", "cell"],
          ["In progress", ":In Progress:", "cell"],
          ["PARTIALLY FIXED", ":Partially Fixed:", "label"],
          ["高", ":高:", "label"],
          ["Not retested", ":Not Retested:", "bold"],
        ]);

        expect(applyCandidates(md, candidates)).toBe(
          [
            "| :Critical: | cRitical | :In Progress: | in Progress |",
            "Severity: :Partially Fixed:",
            "Severity:　High",
            "重要度：　高",
            "重要度：:高:",
            ":Not Retested: **not Retested**",
          ].join("\n"),
        );
      });

      it("1,000行超の長大ドキュメントでも全候補のオフセット・置換全文・スニペット1行制約が破綻しない", () => {
        const blocks: string[] = [];
        for (let i = 0; i < 200; i++) {
          blocks.push(
            `## Finding ${i}`,
            `Severity: High`,
            `| F-${i} | Critical | Open |`,
            "```",
            "Severity: Low",
            "```",
            `<!-- **Fixed** -->`,
            `[link-${i}](https://example.com/${i}?Severity:Critical)`,
          );
        }
        const md = blocks.join("\n");
        expect(md.split("\n").length).toBeGreaterThan(1000);

        const candidates = detectBadgeCandidates(md);
        expect(candidates).toHaveLength(600);
        expect(candidates.every((c) => !/[\r\n]/.test(c.snippet))).toBe(true);
        expect(candidates.every((c) => md.slice(c.start, c.end) === c.keyword)).toBe(true);

        const rewritten = applyCandidates(md, candidates);
        expect(rewritten).toContain("Severity: :High:");
        expect(rewritten).toContain("| F-199 | :Critical: | :Open: |");
        expect(rewritten).toContain("```\nSeverity: Low\n```");
        expect(rewritten).toContain("<!-- **Fixed** -->");
        expect(rewritten).toContain("[link-199](https://example.com/199?Severity:Critical)");
        expect(detectBadgeCandidates(rewritten)).toEqual([]);
      });
    });

    describe("異常系・誤変換防止（除外領域）", () => {
      it("YAMLフロントマター内のキーワードを誤検出せず、直後の本文および途中の水平線挟み本文のみ検出する", () => {
        const md = [
          "---",
          "# frontmatter comment",
          "title: Report",
          "status: Draft",
          "severity: Critical",
          'summary: "**High** 「Open」"',
          "table: | Low |",
          "---",
          "Severity: High",
          "",
          "---",
          "Status: Fixed",
          "---",
        ].join("\n");

        const candidates = detectBadgeCandidates(md);
        expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
          ["High", ":High:", "label"],
          ["Fixed", ":Fixed:", "label"],
        ]);

        expect(applyCandidates(md, candidates)).toBe(
          [
            "---",
            "# frontmatter comment",
            "title: Report",
            "status: Draft",
            "severity: Critical",
            'summary: "**High** 「Open」"',
            "table: | Low |",
            "---",
            "Severity: :High:",
            "",
            "---",
            "Status: :Fixed:",
            "---",
          ].join("\n"),
        );
      });

      it("単一行・複数行HTMLコメント内を除外し、コメント外・インラインコード内コメント記号・未閉鎖コメント後の本文を誤除外しない", () => {
        const md = [
          "<!-- Severity: High **Critical** 「Open」 -->",
          "<!--",
          "| ID | Severity |",
          "| --- | --- |",
          "| F-1 | Critical |",
          "Status: Draft",
          "-->",
          "通常行の **High** と <!-- **Low** --> の後の「Fixed」",
          "コード内の `<!--` の後にある **Medium** はコメントではない。",
          "<!-- 未閉鎖のコメント開始の後ろにある **Critical**",
        ].join("\n");

        const candidates = detectBadgeCandidates(md);
        expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
          ["High", ":High:", "bold"],
          ["Fixed", ":Fixed:", "quote"],
          ["Medium", ":Medium:", "bold"],
          ["Critical", ":Critical:", "bold"],
        ]);

        expect(applyCandidates(md, candidates)).toBe(
          [
            "<!-- Severity: High **Critical** 「Open」 -->",
            "<!--",
            "| ID | Severity |",
            "| --- | --- |",
            "| F-1 | Critical |",
            "Status: Draft",
            "-->",
            "通常行の :High: と <!-- **Low** --> の後の:Fixed:",
            "コード内の `<!--` の後にある :Medium: はコメントではない。",
            "<!-- 未閉鎖のコメント開始の後ろにある :Critical:",
          ].join("\n"),
        );
      });

      it("MarkdownリンクURL・画像URL・ネスト括弧URL・自動リンク・参照定義・素のURL内を誤検出せず、URL外の候補のみ検出する", () => {
        const md = [
          "[詳細](https://example.com/issues?Severity:High&Status:Open)",
          '[装飾URL](https://example.com/**Critical**/「Fixed」 "Status: Draft")',
          "[括弧URL](https://en.wikipedia.org/wiki/Test_(v1)?Severity:Low)",
          "![画像](https://example.com/badge?Severity:Medium)",
          "自動リンク <https://example.com/?Status:Open> と素URL https://example.com/search?Severity:High",
          '[ref]: https://example.com/**Critical** "Severity: High"',
          "[リンク](https://example.com/?Severity:Low) の結果 **Critical** を確認。",
        ].join("\n");

        const candidates = detectBadgeCandidates(md);
        expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
          ["Critical", ":Critical:", "bold"],
        ]);

        expect(applyCandidates(md, candidates)).toBe(
          [
            "[詳細](https://example.com/issues?Severity:High&Status:Open)",
            '[装飾URL](https://example.com/**Critical**/「Fixed」 "Status: Draft")',
            "[括弧URL](https://en.wikipedia.org/wiki/Test_(v1)?Severity:Low)",
            "![画像](https://example.com/badge?Severity:Medium)",
            "自動リンク <https://example.com/?Status:Open> と素URL https://example.com/search?Severity:High",
            '[ref]: https://example.com/**Critical** "Severity: High"',
            "[リンク](https://example.com/?Severity:Low) の結果 :Critical: を確認。",
          ].join("\n"),
        );
      });

      it("4連フェンスコード・チルダ内バッククォート・閉じ忘れフェンス・2連インラインコード・エスケープバッククォートを正確に処理する", () => {
        const md = [
          "````markdown",
          "```",
          "**Critical**",
          "```",
          "Severity: High",
          "````",
          "~~~",
          "```",
          "「Open」",
          "~~~",
          "2連コード `` `x` **Low** `` は除外、エスケープ \\`**Medium**\\` は検出。",
          "```",
          "閉じ忘れフェンス内の **Fixed** と Severity: High",
        ].join("\n");

        const candidates = detectBadgeCandidates(md);
        expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
          ["Medium", ":Medium:", "bold"],
        ]);
        expect(md.slice(candidates[0].start, candidates[0].end)).toBe("**Medium**");
      });
    });

    describe("セキュリティ・否定条件", () => {
      it("HTML風文字列や置換特殊トークン（$&, $$, $1）を含む行でも意図しないタグ注入や構文破壊を起こさない", () => {
        const md = [
          "<script>alert(1)</script> Severity: High <img src=x onerror=alert(1)>",
          "価格 $& $$ $1 の報告は **Critical** かつ「Open」である。",
          "`<svg onload=alert(1)>` | Risk Accepted | <b>bold</b>",
        ].join("\n");

        const candidates = detectBadgeCandidates(md);
        expect(candidates.map((c) => [c.keyword, c.replacement, c.reason])).toEqual([
          ["High", ":High:", "label"],
          ["Critical", ":Critical:", "bold"],
          ["Open", ":Open:", "quote"],
        ]);

        const rewritten = applyCandidates(md, candidates);
        expect(rewritten).toBe(
          [
            "<script>alert(1)</script> Severity: :High: <img src=x onerror=alert(1)>",
            "価格 $& $$ $1 の報告は :Critical: かつ:Open:である。",
            "`<svg onload=alert(1)>` | Risk Accepted | <b>bold</b>",
          ].join("\n"),
        );
      });
    });

    describe("繰り返し・状態分離・冪等性", () => {
      it("全判定種別（cell/label/bold/quote）を含む文書に適用した後、再検出すると常に候補0件になり二重バッジ化しない", () => {
        const md = [
          "| ID | 重要度 | ステータス |",
          "| --- | --- | --- |",
          "| 1 | Critical | Open |",
          "| 2 | 高 | 再テスト待ち |",
          "Severity: High, Status: In Progress",
          "重要度：緊急 / 修正状況：部分的に修正",
          "所見は **Risk Accepted** および「Not Retested」とする。",
        ].join("\n");

        const first = detectBadgeCandidates(md);
        expect(first).toHaveLength(10);

        const onceApplied = applyCandidates(md, first);
        expect(onceApplied).not.toMatch(/::(?:Critical|Open|High|In Progress|Risk Accepted|Not Retested)::/);
        expect(detectBadgeCandidates(onceApplied)).toEqual([]);

        // 2回適用しても文字列が1文字も変化しない
        const twiceApplied = applyCandidates(onceApplied, detectBadgeCandidates(onceApplied));
        expect(twiceApplied).toBe(onceApplied);
      });
    });

    describe("不変条件（Invariant）", () => {
      it("任意の部分集合を同時適用しても候補は昇順非重複で文字長差分・非対象領域が厳密保存される", () => {
        const md = [
          "先頭 **Critical** 中間 Severity: High 末尾「Open」",
          "| A | Medium | Fixed |",
          "重要度：低 / **In Progress** / 「修正済み」",
        ].join("\n");

        const all = detectBadgeCandidates(md);
        expect(all).toHaveLength(8);

        // 全候補が昇順・非重複・有効範囲であること
        for (let i = 0; i < all.length; i++) {
          const c = all[i];
          expect(c.start).toBeGreaterThanOrEqual(0);
          expect(c.start).toBeLessThan(c.end);
          expect(c.end).toBeLessThanOrEqual(md.length);
          if (i > 0) {
            expect(all[i - 1].end).toBeLessThanOrEqual(c.start);
          }
        }

        const subsets: BadgeCandidate[][] = [
          all,
          all.filter((_, i) => i % 2 === 0),
          all.filter((_, i) => i % 2 === 1),
          all.slice(0, 3),
        ];

        for (const subset of subsets) {
          const expectedDelta = subset.reduce(
            (sum, c) => sum + c.replacement.length - (c.end - c.start),
            0,
          );
          const applied = applyCandidates(md, subset);
          expect(applied.length).toBe(md.length + expectedDelta);

          // 非対象スパンがすべて元文書のまま1文字も欠損・重複していないことを検証
          let origCursor = 0;
          let appliedCursor = 0;
          for (const c of subset) {
            const untouchedOrig = md.slice(origCursor, c.start);
            const untouchedApplied = applied.slice(appliedCursor, appliedCursor + untouchedOrig.length);
            expect(untouchedApplied).toBe(untouchedOrig);
            appliedCursor += untouchedOrig.length;

            expect(applied.slice(appliedCursor, appliedCursor + c.replacement.length)).toBe(c.replacement);
            appliedCursor += c.replacement.length;
            origCursor = c.end;
          }
          expect(applied.slice(appliedCursor)).toBe(md.slice(origCursor));
        }
      });
    });
  });
});
