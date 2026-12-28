import "@fontsource/archivo-black";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/manrope";
import "./globals.css";

export const metadata = {
  title: "Diraya | دراية — One Company Brain. Multiplayer AI.",
  description:
    "Explore how teammates and AI agents can share research, check sources and review work together in Microsoft Teams.",
  icons: { icon: "/diraya.svg" },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
