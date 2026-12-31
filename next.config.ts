import { execSync } from "node:child_process";
import type { NextConfig } from "next";
import { buildSecurityHeaders } from "./src/lib/security-headers";

export const GITHUB_PAGES_BASE_PATH = "/skopos-publisher";

export interface NextConfigOptions {
  buildTarget?: string;
  isDev?: boolean;
  commitSha?: string;
}

export function getCommitSha(): string {
  const fromEnv = process.env.NEXT_PUBLIC_COMMIT_SHA?.trim();
  if (fromEnv) {
    return fromEnv;
  }

  try {
    return execSync("git rev-parse --short HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "";
  }
}

export function createNextConfig({
  buildTarget,
  isDev = false,
  commitSha,
}: NextConfigOptions = {}): NextConfig {
  const resolvedCommitSha =
    commitSha !== undefined ? commitSha.trim() : getCommitSha();
  const env = {
    NEXT_PUBLIC_COMMIT_SHA: resolvedCommitSha,
  };

  if (buildTarget === "export") {
    return {
      output: "export",
      basePath: GITHUB_PAGES_BASE_PATH,
      reactStrictMode: true,
      env,
    };
  }

  return {
    output: "standalone",
    reactStrictMode: true,
    env,
    async headers() {
      return [
        {
          source: "/(.*)",
          headers: buildSecurityHeaders({ isDev }),
        },
      ];
    },
  };
}

const nextConfig: NextConfig = createNextConfig({
  buildTarget: process.env.BUILD_TARGET,
  isDev: process.env.NODE_ENV === "development",
});

export default nextConfig;
