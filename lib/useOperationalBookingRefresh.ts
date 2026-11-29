"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function useOperationalBookingRefresh() {
  const router = useRouter();
  useEffect(() => {
    function refreshVisible() {
      if (document.visibilityState === "visible") router.refresh();
    }
    const timer = window.setInterval(refreshVisible, 60_000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [router]);
}
