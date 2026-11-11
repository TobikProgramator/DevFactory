import type { Metadata } from "next";
import { Geist, JetBrains_Mono } from "next/font/google";

import { AppShell } from "@/components/app-shell";

import "./globals.css";

// One family for UI and headings: Geist. Headings differ by size and weight, not by face.
const sans = Geist({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-sans" });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: "DevFactory",
  description: "Autonomous AI software development company",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="font-sans text-base">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
