import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Runner Panel",
  description: "Painel para gerenciar GitHub Actions self-hosted runners em Docker",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
