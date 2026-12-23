import type { MetadataRoute } from "next";
import { POLICY_LAST_UPDATED, SITE_URL } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: `${SITE_URL}/`,
      lastModified: new Date(POLICY_LAST_UPDATED),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${SITE_URL}/privacy-policy`,
      lastModified: new Date(POLICY_LAST_UPDATED),
      changeFrequency: "yearly",
      priority: 0.8,
    },
  ];
}
