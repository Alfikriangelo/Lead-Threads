import type { Metadata, Viewport } from "next";
import "./product.css";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f4f5f8",
  colorScheme: "light",
};

export default function ProductLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="app-product min-h-dvh bg-paper text-ink antialiased">
      {children}
    </div>
  );
}
