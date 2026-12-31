import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createNextConfig,
  getCommitSha,
  GITHUB_PAGES_BASE_PATH,
} from "../../next.config";
import { buildSecurityHeaders } from "./security-headers";

describe("createNextConfig", () => {
  const originalCommitSha = process.env.NEXT_PUBLIC_COMMIT_SHA;

  afterEach(() => {
    if (originalCommitSha === undefined) {
      delete process.env.NEXT_PUBLIC_COMMIT_SHA;
    } else {
      process.env.NEXT_PUBLIC_COMMIT_SHA = originalCommitSha;
    }
  });

  it("configures static export with basePath and without headers when BUILD_TARGET is export", () => {
    const config = createNextConfig({
      buildTarget: "export",
      isDev: false,
      commitSha: "3f76849",
    });

    expect(config.output).toBe("export");
    expect(config.basePath).toBe(GITHUB_PAGES_BASE_PATH);
    expect(config.basePath).toBe("/skopos-publisher");
    expect(config.reactStrictMode).toBe(true);
    expect(config.env).toEqual({ NEXT_PUBLIC_COMMIT_SHA: "3f76849" });
    expect(config.headers).toBeUndefined();
    expect("headers" in config).toBe(false);
  });

  it("configures standalone output with production security headers by default", async () => {
    const config = createNextConfig({ commitSha: "3f76849" });

    expect(config.output).toBe("standalone");
    expect(config.basePath).toBeUndefined();
    expect(config.reactStrictMode).toBe(true);
    expect(config.env).toEqual({ NEXT_PUBLIC_COMMIT_SHA: "3f76849" });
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
    expect(config.env).toEqual({ NEXT_PUBLIC_COMMIT_SHA: expect.any(String) });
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
      expect(config.env).toEqual({ NEXT_PUBLIC_COMMIT_SHA: expect.any(String) });
      expect(typeof config.headers).toBe("function");
    }
  });

  it("sets trimmed NEXT_PUBLIC_COMMIT_SHA from env in both export and standalone configs", () => {
    process.env.NEXT_PUBLIC_COMMIT_SHA = "  abc1234  ";

    expect(getCommitSha()).toBe("abc1234");
    expect(createNextConfig({ buildTarget: "export" }).env).toEqual({
      NEXT_PUBLIC_COMMIT_SHA: "abc1234",
    });
    expect(createNextConfig({ buildTarget: "standalone" }).env).toEqual({
      NEXT_PUBLIC_COMMIT_SHA: "abc1234",
    });
  });

  it("resolves short git commit SHA when NEXT_PUBLIC_COMMIT_SHA is unset or blank", () => {
    process.env.NEXT_PUBLIC_COMMIT_SHA = "   ";

    const sha = getCommitSha();
    expect(sha).toMatch(/^[0-9a-f]{7,}$/);
    expect(createNextConfig({ buildTarget: "export" }).env).toEqual({
      NEXT_PUBLIC_COMMIT_SHA: sha,
    });
    expect(createNextConfig().env).toEqual({
      NEXT_PUBLIC_COMMIT_SHA: sha,
    });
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
