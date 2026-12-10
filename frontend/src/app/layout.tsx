import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TradingCharts",
  description: "Lokale Trading-Analyseplattform mit MetaTrader 5",
  applicationName: "TradingCharts",
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "TradingCharts", statusBarStyle: "black-translucent" },
  robots: { index: false, follow: false }, // private Anwendung
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1, // kein Seiten-Zoom per Pinch/Doppeltipp: Chart und Preisachse bleiben fixiert
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#131722",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="de">
      <body>{children}</body>
    </html>
  );
}
