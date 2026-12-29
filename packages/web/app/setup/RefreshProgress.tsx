"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function RefreshProgress() {
  const router = useRouter();
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !document.querySelector("#setup-edit[open]")) router.refresh();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [router]);
  return null;
}
