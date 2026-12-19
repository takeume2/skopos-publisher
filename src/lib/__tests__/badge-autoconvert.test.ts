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
});
