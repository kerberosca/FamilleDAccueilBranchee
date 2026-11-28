import type { Metadata } from "next";
import Script from "next/script";
import { Outfit } from "next/font/google";
import "./globals.css";
import { AuthProvider } from "../lib/auth-context";
import { DevModeProvider } from "../lib/dev-mode";
import { MaintenanceProvider } from "../lib/maintenance-context";
import { AppFrame } from "../components/app-frame";

const outfit = Outfit({
  subsets: ["latin"],
  variable: "--font-outfit",
  display: "swap",
});

export const metadata: Metadata = {
  icons: { icon: "/images/logo.png" },
  title: "FAB — Famille d'accueil branchée",
  description:
    "Là où les familles d'accueil trouvent leur soutien. Trouvez des alliés: gardien compétent, entretien ménage ou tutorat près de chez vous. Une initiative Forméduc.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr" className={outfit.variable} data-scroll-behavior="smooth">
      <body className="min-h-screen font-sans">
        <Script
          id="hs-script-loader"
          src="//js-na2.hs-scripts.com/246205280.js"
          strategy="afterInteractive"
        />
        <AuthProvider>
          <MaintenanceProvider>
            <DevModeProvider>
              <AppFrame>{children}</AppFrame>
            </DevModeProvider>
          </MaintenanceProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
