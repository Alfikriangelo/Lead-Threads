import type { Metadata, Viewport } from "next";
import PolicyContent from "@/components/PolicyContent";
import { POLICY_LAST_UPDATED, SITE_NAME } from "@/lib/site";

const title = "Privacy Policy | Threads Lead Finder";
const description = "Privacy information for Threads Lead Finder.";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: "/privacy-policy" },
  openGraph: {
    type: "article",
    url: "/privacy-policy",
    siteName: SITE_NAME,
    locale: "en_US",
    title,
    description,
    modifiedTime: POLICY_LAST_UPDATED,
  },
  twitter: {
    card: "summary",
    title,
    description,
  },
  robots: {
    index: true,
    follow: true,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f4f5f8",
  colorScheme: "light",
};

/** Legacy short path; /privacy-policy is canonical and both render the same policy. */
export default function PolicyPage() {
  return <PolicyContent />;
}
