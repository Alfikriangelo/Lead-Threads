import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "@fontsource-variable/space-grotesk";
import "./globals.css";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import { Analytics } from "@vercel/analytics/next";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Threads Lead Finder | Find clients on Threads",
    template: `%s | ${SITE_NAME}`,
  },
  description:
    "Find people asking for websites on Threads, score every lead with AI, and reply from one focused workspace.",
  applicationName: SITE_NAME,
  authors: [{ name: SITE_NAME }],
  creator: SITE_NAME,
  publisher: SITE_NAME,
  openGraph: {
    type: "website",
    url: "/",
    siteName: SITE_NAME,
    locale: "en_US",
    title: "Turn Threads posts into your next client | Threads Lead Finder",
    description:
      "Find people asking for websites on Threads, score every lead with AI, and reply from one focused workspace.",
  },
  twitter: {
    card: "summary",
    title: "Turn Threads posts into your next client | Threads Lead Finder",
    description:
      "Find people asking for websites on Threads, score every lead with AI, and reply from one focused workspace.",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#07070f",
  colorScheme: "dark",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
