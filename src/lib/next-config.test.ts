import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createNextConfig, GITHUB_PAGES_BASE_PATH } from "../../next.config";
import { buildSecurityHeaders } from "./security-headers";

describe("createNextConfig", () => {
  it("configures static export with basePath and without headers when BUILD_TARGET is export", () => {
    const config = createNextConfig({ buildTarget: "export", isDev: false });

    expect(config.output).toBe("export");
    expect(config.basePath).toBe(GITHUB_PAGES_BASE_PATH);
    expect(config.basePath).toBe("/skopos-publisher");
    expect(config.reactStrictMode).toBe(true);
    expect(config.headers).toBeUndefined();
    expect("headers" in config).toBe(false);
  });

  it("configures standalone output with production security headers by default", async () => {
    const config = createNextConfig();

    expect(config.output).toBe("standalone");
    expect(config.basePath).toBeUndefined();
    expect(config.reactStrictMode).toBe(true);
    expect(typeof config.headers).toBe("function");

    const rules = await config.headers!();
    expect(rules).toEqual([
      {
        source: "/(.*)",
        headers: buildSecurityHeaders({ isDev: false }),
      },
    ]);
  });

  it("passes isDev to security headers when running in development mode", async () => {
    const config = createNextConfig({ buildTarget: undefined, isDev: true });

    expect(config.output).toBe("standalone");
    const rules = await config.headers!();
    expect(rules).toEqual([
      {
        source: "/(.*)",
        headers: buildSecurityHeaders({ isDev: true }),
      },
    ]);
  });

  it("falls back to standalone output for non-export BUILD_TARGET values", async () => {
    for (const buildTarget of ["", "standalone", "EXPORT", "production"]) {
      const config = createNextConfig({ buildTarget, isDev: false });

      expect(config.output).toBe("standalone");
      expect(config.basePath).toBeUndefined();
      expect(typeof config.headers).toBe("function");
    }
  });
});

describe("GitHub Pages static export assets", () => {
  it("includes public/.nojekyll so static export outputs out/.nojekyll", () => {
    const nojekyllPath = path.resolve(process.cwd(), "public/.nojekyll");
    expect(fs.existsSync(nojekyllPath)).toBe(true);
  });
});

describe("App Router favicon metadata asset", () => {
  it("provides a valid SVG icon at src/app/icon.svg so browsers do not 404 on /favicon.ico", () => {
    const iconPath = path.resolve(process.cwd(), "src/app/icon.svg");
    expect(fs.existsSync(iconPath)).toBe(true);

    const svg = fs.readFileSync(iconPath, "utf8");
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toMatch(/viewBox="0 0 \d+ \d+"/);
    expect(svg).toMatch(/width="\d+"/);
    expect(svg).toMatch(/height="\d+"/);
    expect(svg).toContain("</svg>");
  });
});
