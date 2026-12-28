import "@fontsource/archivo-black";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/manrope";
import "./globals.css";

export const metadata = {
  title: "Diraya | دراية — One Company Brain. Multiplayer AI.",
  description:
    "Work with colleagues and one shared AI agent in the software your organisation already uses. Find company policies and review drafts together.",
  icons: { icon: "/diraya.svg" },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
