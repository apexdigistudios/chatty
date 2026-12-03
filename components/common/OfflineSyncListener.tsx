'use client';

import { useEffect } from "react";
import { syncOfflineData } from "@/services/offlineSync";
import { supabase } from "@/lib/supabase";

const REFRESH_INTERVAL_MS = 5 * 60 * 1000;

export function OfflineSyncListener() {
  useEffect(() => {
    let authInitialized = false;
    let syncRequested = false;
    let scheduledSync: number | null = null;

    const sync = () => {
      if (!authInitialized) {
        syncRequested = true;
        return;
      }
      if (document.visibilityState !== "visible" || navigator.onLine === false) {
        syncRequested = true;
        return;
      }
      syncRequested = false;
      void syncOfflineData().catch((error: unknown) => {
        console.warn("Background offline sync failed.", error);
      });
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event !== "INITIAL_SESSION") return;
      authInitialized = true;
      if (syncRequested) {
        scheduledSync = window.setTimeout(sync, 0);
      }
    });

    sync();
    window.addEventListener("online", sync);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    const intervalId = window.setInterval(sync, REFRESH_INTERVAL_MS);

    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
      window.clearInterval(intervalId);
      subscription.unsubscribe();
      if (scheduledSync !== null) window.clearTimeout(scheduledSync);
    };
  }, []);

  return null;
}
