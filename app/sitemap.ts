import type { MetadataRoute } from "next";
import { site } from "@/content/site";

export default function sitemap(): MetadataRoute.Sitemap {
  // /privacy and /terms now 308-redirect to app.forgelearning.app, so the
  // sitemap lists only the homepage.
  return [
    {
      url: site.seo.url,
      changeFrequency: "monthly",
      priority: 1,
    },
  ];
}
