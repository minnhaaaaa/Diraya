"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";

export function RefreshProgress() {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const delay = useRef(750);
  useEffect(() => {
    // Each refresh verifies the Microsoft session. Wait for it to finish before scheduling another.
    if (refreshing) return;
    let timer: number;
    function schedule(resume = false) {
      window.clearTimeout(timer);
      if (document.hidden) return;
      timer = window.setTimeout(() => {
        delay.current = Math.min(delay.current * 2, 10_000);
        startTransition(() => router.refresh());
      }, resume ? 0 : delay.current);
    }
    const resume = () => schedule(true);
    schedule();
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [router, refreshing]);
  return null;
}
