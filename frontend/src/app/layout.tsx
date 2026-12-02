import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TradingCharts",
  description: "Lokale Trading-Analyseplattform mit MetaTrader 5",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="de">
      <body>{children}</body>
    </html>
  );
}
