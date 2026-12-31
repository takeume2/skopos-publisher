import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const globalsCssPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../globals.css",
);

function extractAtRuleBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match) return "";
  const openBraceIndex = css.indexOf("{", match.index);
  if (openBraceIndex === -1) return "";
  let depth = 0;
  for (let i = openBraceIndex; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) {
        return css.slice(openBraceIndex + 1, i);
      }
    }
  }
  return "";
}

describe("globals.css Paged.js layout rules", () => {
  it("defines display: flow-root on .pagedjs_page_content > div to prevent margin collapse (Issue #269)", () => {
    const css = readFileSync(globalsCssPath, "utf-8");

    expect(css).toMatch(
      /\.pagedjs_page_content\s*>\s*div\s*\{[^}]*display\s*:\s*flow-root\s*;/,
    );
  });

  it("uses transition-duration: 0s !important under prefers-reduced-motion: reduce (Issue #337)", () => {
    const css = readFileSync(globalsCssPath, "utf-8");
    const reducedMotionBlock = extractAtRuleBlock(
      css,
      /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/,
    );

    expect(reducedMotionBlock).toMatch(
      /transition-duration\s*:\s*0s\s*!important\s*;/,
    );
    expect(reducedMotionBlock).not.toMatch(
      /transition-duration\s*:\s*0\.01ms\s*!important\s*;/,
    );
  });

  it("hides .paged-measure-host in @media print and disables transitions/animations in normal rules (Issue #337)", () => {
    const css = readFileSync(globalsCssPath, "utf-8");
    const printBlock = extractAtRuleBlock(css, /@media\s+print\s*\{/);
    const reducedMotionBlock = extractAtRuleBlock(
      css,
      /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/,
    );

    expect(printBlock).toMatch(
      /\.no-print\s*\{[^}]*display\s*:\s*none\s*!important\s*;/,
    );
    expect(printBlock).toMatch(
      /\.paged-measure-host\s*\{[^}]*display\s*:\s*none\s*!important\s*;/,
    );

    const measureHostRuleMatch = css.match(
      /\.paged-measure-host\s*,\s*\.paged-measure-host\s*\*\s*\{([^}]*)\}/,
    );
    expect(measureHostRuleMatch).not.toBeNull();
    const ruleBody = measureHostRuleMatch?.[1] ?? "";
    expect(ruleBody).toMatch(/transition\s*:\s*none\s*!important\s*;/);
    expect(ruleBody).toMatch(/animation\s*:\s*none\s*!important\s*;/);
    expect(printBlock).not.toMatch(
      /\.paged-measure-host\s*,\s*\.paged-measure-host\s*\*/,
    );
    expect(reducedMotionBlock).not.toMatch(
      /\.paged-measure-host\s*,\s*\.paged-measure-host\s*\*/,
    );
  });
});
