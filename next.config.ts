import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The legal pages now live on the Forge Learning web app. 308 keeps the
  // method and tells crawlers the move is permanent.
  // Plan r3.4 7.2, 7.3 (N3-O2): token pages, their POST routes and the static result pages.
  async headers() {
    const h = [
      { key: "Cache-Control", value: "no-store" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Robots-Tag", value: "noindex" },
    ];
    return [
      "/waitlist/confirm",
      "/api/waitlist/confirm",
      "/waitlist/confirmed",
      "/waitlist/confirm-invalid",
      "/waitlist/unsubscribe",
      "/api/waitlist/unsubscribe",
      "/waitlist/unsubscribed",
    ].map((source) => ({ source, headers: h }));
  },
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
