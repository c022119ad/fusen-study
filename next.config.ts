import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  experimental: {
    serverActions: {
      // mdの一括アップロード用
      bodySizeLimit: "5mb",
    },
  },
};

export default nextConfig;
