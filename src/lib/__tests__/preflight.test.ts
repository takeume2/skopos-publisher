import { describe, it, expect } from "vitest";
import { runPreflightCheck } from "@/lib/preflight";

describe("preflight check (#9, #264)", () => {
  it("always checks the 3 core categories (incomplete, unresolved-asset, metadata) without NG word matching", () => {
    const md = [
      "---",
      'title: "本番運用設計書"',
      'author: "インフラ運用部"',
      'date: "2026-11-28"',
      "cover: false",
      'cover_image: "asset:missing_cover.png"',
      "---",
      "",
      "ProjectX や 社内限定 などの任意語句は警告しない。",
      "未確定項目は TODO です。",
    ].join("\n");

    const report = runPreflightCheck(md, {});
    const categories = report.issues.map((i) => i.category);

    expect(categories).toEqual(["unresolved-asset", "incomplete"]);
    expect(report.issues.some((i) => i.label === "ProjectX")).toBe(false);
    expect(report.issues.some((i) => i.label === "社内限定")).toBe(false);
    expect(report.summary.coverImageStatus).toBe("missing");
  });

  it("detects TBD/TODO/FIXME/XXX and Japanese placeholders while ignoring code blocks, inline code, HTML comments, and normal words like 仮想", () => {
    const md = [
      "---",
      'title: "システム設計書（仮）"',
      'author: "設計チーム"',
      'date: "2026-11-28"',
      "cover: true",
      "---",
      "",
      "# 概要",
      "要件定義は TBD です。",
      "この箇所は要確認です。",
      "仮想環境と仮説検証は問題ない通常単語です。",
      "インラインコードの `TODO` や `TBD` は無視される。",
      "<!-- 社内メモ TODO TBD -->",
      "```ts",
      "// TODO: コードブロック内は無視",
      "const status = 'FIXME';",
      "```",
    ].join("\n");

    const report = runPreflightCheck(md, {});
    const incomplete = report.issues.filter((i) => i.category === "incomplete");

    expect(incomplete.map((i) => ({ label: i.label, line: i.line }))).toEqual([
      { label: "（仮）", line: 2 },
      { label: "TBD", line: 9 },
      { label: "要確認", line: 10 },
    ]);
  });

  it("detects missing/default metadata, sample leftovers, and unresolved frontmatter assets", () => {
    const md = [
      "---",
      'title: "新規ドキュメント"',
      'author: ""',
      'date: ""',
      "cover: true",
      'logo: "asset:missing_logo.png"',
      'confidential_mode: "strict"',
      'confidential_label: "社外秘"',
      'page_size: "A4"',
      'orientation: "landscape"',
      "---",
      "",
      "株式会社サンプル向けの ProjectX 提案資料です。",
    ].join("\n");

    const report = runPreflightCheck(md, {});

    expect(report.summary).toEqual({
      cover: true,
      backCover: true,
      toc: true,
      logoStatus: "missing",
      coverImageStatus: "none",
      confidentialLabel: "社外秘",
      pageLabel: "A4 横",
    });

    const labels = report.issues.map((i) => `${i.category}:${i.label}`);
    expect(labels).toContain("metadata:タイトル未設定");
    expect(labels).toContain("metadata:作成者未設定");
    expect(labels).toContain("metadata:日付未設定");
    expect(labels).toContain("unresolved-asset:ロゴ画像");
    expect(labels).toContain("metadata:サンプル仮値");
    expect(labels).toHaveLength(5);
  });

  it("returns zero issues for a clean, complete document", () => {
    const md = [
      "---",
      'title: "本番運用設計書"',
      'author: "インフラ運用部"',
      'date: "2026-11-28"',
      "cover: true",
      'logo: "asset:shared_logo"',
      "---",
      "",
      "# 1. 方針",
      "ProjectX を含むすべての項目が確定しています。",
    ].join("\n");

    const report = runPreflightCheck(md, {
      "asset:shared_logo": "data:image/png;base64,AAAA",
    });

    expect(report.issues).toEqual([]);
    expect(report.summary.logoStatus).toBe("configured");
    expect(report.summary.cover).toBe(true);
    expect(report.summary.confidentialLabel).toBeNull();
  });

  it("detects Markdown syntax issues (heading skip, consecutive blank lines, trailing whitespace, empty links, unclosed fence) with line numbers (#344)", () => {
    const md = [
      "---", // L1
      'title: "本番運用設計書"', // L2
      'author: "インフラ運用部"', // L3
      'date: "2026-11-28"', // L4
      "cover: true", // L5
      "---", // L6
      "", // L7
      "## セクション", // L8
      "#### 飛び見出し", // L9
      "", // L10
      "", // L11
      "", // L12 (3rd consecutive blank line)
      "", // L13 (4th consecutive blank line - same run, not duplicated)
      "半角スペース1個 ", // L14
      "半角スペース3個   ", // L15
      "タブ文字\t", // L16
      "全角スペース　", // L17
      "詳細は [こちら]() を参照してください。", // L18
      "図解: ![構成図]()", // L19
      "空白リンク: [説明](   )", // L20
      "```ts", // L21 (unclosed fenced code block)
      "const unclosed = true;", // L22
    ].join("\n");

    const report = runPreflightCheck(md, {});
    const syntax = report.issues.filter((i) => i.category === "syntax");

    expect(syntax.map((i) => ({ label: i.label, line: i.line }))).toEqual([
      { label: "見出しレベル飛び", line: 9 },
      { label: "連続空行", line: 12 },
      { label: "行末空白", line: 14 },
      { label: "行末空白", line: 15 },
      { label: "行末空白", line: 16 },
      { label: "行末空白", line: 17 },
      { label: "空のリンク先", line: 18 },
      { label: "空のリンク先", line: 19 },
      { label: "空のリンク先", line: 20 },
      { label: "コードブロック未閉じ", line: 21 },
    ]);
    expect(syntax[0]?.message).toContain("H2");
    expect(syntax[0]?.message).toContain("H4");
    expect(syntax[0]?.snippet).toBe("#### 飛び見出し");
    expect(syntax[9]?.snippet).toBe("```ts");

    const enReport = runPreflightCheck(md, {}, { locale: "en" });
    const enSyntax = enReport.issues.filter((i) => i.category === "syntax");
    expect(enSyntax.map((i) => i.label)).toContain("Unclosed Code Block");
    expect(enSyntax.map((i) => i.label)).toContain("Skipped Heading Level");
    expect(enSyntax.map((i) => i.label)).toContain("Consecutive Blank Lines");
    expect(enSyntax.map((i) => i.label)).toContain("Trailing Whitespace");
    expect(enSyntax.map((i) => i.label)).toContain("Empty Link Destination");
  });

  it("detects unclosed tilde fenced code blocks (~~~) even if ``` appears inside (#344)", () => {
    const md = [
      "---",
      'title: "設計書"',
      'author: "設計部"',
      'date: "2026-11-28"',
      "cover: false",
      "---",
      "",
      "~~~markdown",
      "```",
      "not closing tilde fence",
    ].join("\n");

    const report = runPreflightCheck(md, {});
    const syntax = report.issues.filter((i) => i.category === "syntax");

    expect(syntax.map((i) => ({ label: i.label, line: i.line }))).toEqual([
      { label: "コードブロック未閉じ", line: 8 },
    ]);
  });

  it("does not false-positive on code blocks, inline code, 2-space hard breaks, frontmatter, or valid headings (#344)", () => {
    const md = [
      "---",
      'title: "本番運用設計書" ',
      'author: "インフラ運用部"',
      'date: "2026-11-28"',
      "cover: true",
      "---",
      "",
      "# 第1章",
      "ハードブレーク記法（半角スペース2個）  ",
      "次の行に続きます。",
      "",
      "",
      "## 第1節",
      "### 第1項",
      "# 第2章",
      "インラインコード `[text]()` や ``![alt]()`` は誤検知されない。",
      "通常のリンク [公式](https://example.com) と画像 ![図](asset:fig.png) は問題ない。",
      "```markdown",
      "#### コードブロック内の見出し飛び",
      "",
      "",
      "",
      "コードブロック内の行末空白   ",
      "[empty]() と ![img]()",
      "```",
      "",
      "~~~text",
      "チルダフェンス内の行末タブ\t",
      "~~~",
    ].join("\n");

    const report = runPreflightCheck(md, { "asset:fig.png": "data:image/png;base64,AAAA" });
    const syntax = report.issues.filter((i) => i.category === "syntax");

    expect(syntax).toEqual([]);
  });

  it("caps syntax issues at MAX_ISSUES_PER_CATEGORY (50) (#344)", () => {
    const lines = [
      "---",
      'title: "設計書"',
      'author: "設計部"',
      'date: "2026-11-28"',
      "cover: false",
      "---",
      "",
      ...Array.from({ length: 60 }, (_, idx) => `行${idx + 1} `),
    ];

    const report = runPreflightCheck(lines.join("\n"), {});
    const syntax = report.issues.filter((i) => i.category === "syntax");

    expect(syntax).toHaveLength(50);
  });
});
