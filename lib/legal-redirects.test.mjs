// Pins the permanent 308 redirects of the landing legal pages to the app.
// `npm test` (node --test). Node >= 22.18 / 23.6 runs the .ts config directly.
import { register } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

// Resolve the "@/" alias used by app/sitemap.ts.
register(new URL("./ts-test-loader.mjs", import.meta.url));
const { default: nextConfig } = await import("../next.config.ts");
const { default: sitemap } = await import("../app/sitemap.ts");

test("next.config redirects /privacy and /terms to the app with 308", async () => {
  assert.equal(typeof nextConfig.redirects, "function");
  const redirects = await nextConfig.redirects();
  assert.deepEqual(redirects, [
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
  ]);
});

test("sitemap no longer lists the redirected /privacy and /terms URLs", () => {
  const urls = sitemap().map((entry) => entry.url);
  assert.deepEqual(urls, ["https://forgelearning.app"]);
});
