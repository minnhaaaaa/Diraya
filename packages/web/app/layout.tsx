import "@fontsource/archivo-black";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/manrope";
import "./globals.css";

export const metadata = {
  title: "Diraya | دراية — Your company AI",
  description:
    "Explore Diraya, a bilingual AI agent designed for UAE teams working in Microsoft Teams.",
  icons: { icon: "/diraya.svg" },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
