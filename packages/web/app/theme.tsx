"use client";

import { useSyncExternalStore } from "react";
import { Moon, Sun } from "@phosphor-icons/react";

export const isLight = () => document.documentElement.dataset.theme === "light";

/** Calls back whenever the visitor or their device changes the colours. */
export function onTheme(change: () => void) {
  const observer = new MutationObserver(change);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

export function ThemeToggle({ ar = false }: { ar?: boolean }) {
  const light = useSyncExternalStore(onTheme, isLight, () => false);
  const label = light
    ? ar ? "الوضع الداكن" : "Use dark mode"
    : ar ? "الوضع الفاتح" : "Use light mode";
  return (
    <button
      type="button"
      className="theme-toggle"
      aria-label={label}
      title={label}
      onClick={() => {
        const next = light ? "dark" : "light";
        document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem("diraya-theme", next);
        } catch {}
      }}
    >
      {light ? <Moon aria-hidden /> : <Sun aria-hidden />}
    </button>
  );
}
