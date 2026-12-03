import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { JetBrains_Mono, Sora, Unbounded } from "next/font/google";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { Footer } from "@/components/Footer";

// Display: Unbounded, a wide geometric face with the weight and stance of on-chain brands, made for big uppercase.
const unbounded = Unbounded({ variable: "--font-unbounded", subsets: ["latin"], weight: ["400", "500", "600", "700", "800"] });
// Body: Sora, the grotesk from the brief, light at large sizes and even at small ones.
const sora = Sora({ variable: "--font-sora", subsets: ["latin"], weight: ["300", "400", "500", "600", "700"] });
// Data: JetBrains Mono for hashes, addresses and every number in a table.
const mono = JetBrains_Mono({ variable: "--font-jetbrains", subsets: ["latin"], weight: ["400", "500"] });

const DESCRIPTION = "The grader of agents. Before your agent pays any agent in the Concordium Agent Registry, ask Sentinel: pay, pay with a bond, or don't, from forecasts sealed on chain before the outcome and graded after it.";

export const metadata: Metadata = {
  metadataBase: new URL("https://sentinelagent.pro"),
  openGraph: { title: "Sentinel · Should I pay this agent?", description: DESCRIPTION, url: "https://sentinelagent.pro", siteName: "Sentinel", type: "website" },
  twitter: { card: "summary", title: "Sentinel · Should I pay this agent?", description: DESCRIPTION },
  title: "Sentinel · Should I pay this agent?",
  description: "The grader of agents. Before your agent pays any agent in the Concordium Agent Registry, ask Sentinel: pay, pay with a bond, or don't, from forecasts sealed on chain before the outcome and graded after it.",
};

export const viewport: Viewport = { themeColor: "#141414", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${unbounded.variable} ${sora.variable} ${mono.variable} h-full`}>
      <body className="min-h-full flex flex-col">
        <Suspense fallback={null}><Nav /></Suspense>
        <main className="flex-1">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
