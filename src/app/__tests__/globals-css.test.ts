import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const globalsCssPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../globals.css",
);

describe("globals.css Paged.js layout rules", () => {
  it("defines display: flow-root on .pagedjs_page_content > div to prevent margin collapse (Issue #269)", () => {
    const css = readFileSync(globalsCssPath, "utf-8");

    expect(css).toMatch(
      /\.pagedjs_page_content\s*>\s*div\s*\{[^}]*display\s*:\s*flow-root\s*;/,
    );
  });
});
