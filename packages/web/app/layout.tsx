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

// Runs before the first paint. Follow the device until the visitor picks a mode.
const theme = `(() => {
  const device = matchMedia("(prefers-color-scheme: light)");
  const apply = () => {
    let mode;
    try { mode = localStorage.getItem("diraya-theme"); } catch {}
    if (mode !== "light" && mode !== "dark") mode = device.matches ? "light" : "dark";
    document.documentElement.dataset.theme = mode;
  };
  apply();
  device.addEventListener("change", apply);
  addEventListener("storage", apply);
})()`;

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: theme }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
