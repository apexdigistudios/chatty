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
    let active = true;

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
    const schedulePendingSync = () => {
      if (!active || !syncRequested || scheduledSync !== null) return;
      scheduledSync = window.setTimeout(() => {
        scheduledSync = null;
        if (active) sync();
      }, 0);
    };
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event !== "INITIAL_SESSION" && event !== "SIGNED_IN" && event !== "SIGNED_OUT") return;
      authInitialized = true;
      schedulePendingSync();
    });
    void supabase.auth.getSession().then(({ error }) => {
      if (!active) return;
      if (error) console.warn("Could not initialize background sync auth state.", error);
      authInitialized = true;
      schedulePendingSync();
    }).catch((error: unknown) => {
      if (!active) return;
      console.warn("Could not initialize background sync auth state.", error);
      authInitialized = true;
      schedulePendingSync();
    });

    sync();
    window.addEventListener("online", sync);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    const intervalId = window.setInterval(sync, REFRESH_INTERVAL_MS);

    return () => {
      active = false;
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
