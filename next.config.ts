import type { NextConfig } from "next";
import { buildSecurityHeaders } from "./src/lib/security-headers";

export const GITHUB_PAGES_BASE_PATH = "/skopos-publisher";

export interface NextConfigOptions {
  buildTarget?: string;
  isDev?: boolean;
}

export function createNextConfig({
  buildTarget,
  isDev = false,
}: NextConfigOptions = {}): NextConfig {
  if (buildTarget === "export") {
    return {
      output: "export",
      basePath: GITHUB_PAGES_BASE_PATH,
      reactStrictMode: true,
    };
  }

  return {
    output: "standalone",
    reactStrictMode: true,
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
