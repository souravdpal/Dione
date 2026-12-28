import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  icons: {
    icon: [{ url: "/hina-icon.png?v=11", type: "image/png", sizes: "192x192" }],
    shortcut: "/hina-icon.png?v=11",
    apple: "/hina-icon.png?v=11",
  },
  title: "Dione — Chat",
  description: "Dione, a private AI workspace and coding agent with research, vision, and rich formatting.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: "#07070c",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} dark h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-white text-zinc-900 dark:bg-[#07070c] dark:text-zinc-100 transition-colors duration-200">
        {children}
      </body>
    </html>
  );
}
