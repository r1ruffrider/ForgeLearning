import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The legal pages now live on the Forge Learning web app. 308 keeps the
  // method and tells crawlers the move is permanent.
  async redirects() {
    return [
      {
        source: "/privacy",
        destination: "https://app.forgelearning.app/privacy",
        statusCode: 308,
      },
      {
        source: "/terms",
        destination: "https://app.forgelearning.app/terms",
        statusCode: 308,
      },
    ];
  },
};

export default nextConfig;
