import type { NextConfig } from "next";

const coreUrl = process.env.RECON_CORE_URL ?? "http://127.0.0.1:4317";

const nextConfig: NextConfig = {
  transpilePackages: ["@recon/shared"],
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  async rewrites() {
    return [
      { source: "/api/recon/health", destination: `${coreUrl}/health` },
      { source: "/api/recon/cases", destination: `${coreUrl}/cases` },
      { source: "/api/recon/cases/:id", destination: `${coreUrl}/cases/:id` }
    ];
  }
};

export default nextConfig;
