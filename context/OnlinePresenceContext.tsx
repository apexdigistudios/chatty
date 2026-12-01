"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { useAuth } from "@/context/AuthContext";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";

const RECENT_WINDOW_MS = 3 * 60 * 1000;
const HEARTBEAT_MS = 60 * 1000;

interface OnlinePresenceValue {
  onlineIds: ReadonlySet<string>;
  lastSeenAtById: Readonly<Record<string, string>>;
  now: number;
}

const OnlinePresenceContext = createContext<OnlinePresenceValue>({
  onlineIds: new Set(),
  lastSeenAtById: {},
  now: Date.now(),
});

export function isRecentlyActive(lastSeenAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastSeenAt) return false;
  const timestamp = Date.parse(lastSeenAt);
  const age = now - timestamp;
  return Number.isFinite(timestamp) && age >= 0 && age <= RECENT_WINDOW_MS;
}

export function useOnlineStatus(
  userId: string | null | undefined,
  lastSeenAt?: string | null
): boolean {
  const presence = useContext(OnlinePresenceContext);
  if (!userId) return false;
  return presence.onlineIds.has(userId) ||
    isRecentlyActive(presence.lastSeenAtById[userId] ?? lastSeenAt, presence.now);
}

export function OnlinePresenceProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [onlineIds, setOnlineIds] = useState<ReadonlySet<string>>(() => new Set());
  const [lastSeenAtById, setLastSeenAtById] = useState<Record<string, string>>({});
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setOnlineIds(new Set());
      setLastSeenAtById({});
      setNow(Date.now());
      return;
    }

    let active = true;
    let subscribed = false;
    let channel: RealtimeChannel | null = null;
    let lastSeenWriteAt = 0;

    const syncPresence = () => {
      if (!active || !channel) return;
      const currentOnlineIds = new Set<string>();
      const currentLastSeen: Record<string, string> = {};

      for (const [presenceKey, entries] of Object.entries(channel.presenceState())) {
        for (const entry of entries as unknown[]) {
          if (!entry || typeof entry !== "object") continue;
          const metadata = entry as Record<string, unknown>;
          const id = typeof metadata.user_id === "string" ? metadata.user_id : presenceKey;
          if (metadata.is_online !== false) currentOnlineIds.add(id);
          if (typeof metadata.last_seen_at === "string") currentLastSeen[id] = metadata.last_seen_at;
        }
      }

      const timestamp = Date.now();
      setNow(timestamp);
      setOnlineIds(currentOnlineIds);
      setLastSeenAtById((previous) => {
        const next = { ...previous, ...currentLastSeen };
        for (const [id, seenAt] of Object.entries(next)) {
          if (!isRecentlyActive(seenAt, timestamp)) delete next[id];
        }
        return next;
      });
    };

    const touchLastSeen = async (force = false) => {
      if (!active || !user?.id || (!force && document.visibilityState !== "visible")) return;
      const timestamp = Date.now();
      if (!force && timestamp - lastSeenWriteAt < HEARTBEAT_MS) return;
      lastSeenWriteAt = timestamp;

      try {
        const { error } = await supabase.rpc("touch_my_last_seen");
        if (error) {
          console.warn("Could not update the current user's last-seen time.", error);
        }
      } catch (error) {
        console.warn("Could not reach the last-seen update endpoint.", error);
      }
    };

    const publishPresence = async () => {
      if (!active || !user?.id || !channel || !subscribed || document.visibilityState !== "visible") return;
      const last_seen_at = new Date().toISOString();
      try {
        const status = await channel.track({
          user_id: user.id,
          is_online: true,
          last_seen_at,
        });
        if (status !== "ok") {
          console.warn("Could not publish online presence.", status);
        }
      } catch (error) {
        console.warn("Could not reach the online presence channel.", error);
      }
      await touchLastSeen();
    };

    channel = supabase
      .channel(
        "online-users",
        user?.id ? { config: { presence: { key: user.id } } } : undefined
      )
      .on("presence", { event: "sync" }, syncPresence)
      .on("presence", { event: "join" }, syncPresence)
      .on("presence", { event: "leave" }, syncPresence)
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          subscribed = true;
          void publishPresence();
          syncPresence();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn("Supabase online presence channel did not connect.", status);
        }
      });

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void publishPresence();
      } else {
        void touchLastSeen(true);
        if (channel && subscribed) {
          void channel.untrack().then((status) => {
            if (status !== "ok") console.warn("Could not pause online presence.", status);
          }).catch((error: unknown) => {
            console.warn("Could not pause online presence.", error);
          });
        }
      }
    };
    const handleActivity = () => void touchLastSeen();
    const heartbeat = window.setInterval(() => void publishPresence(), HEARTBEAT_MS);

    document.addEventListener("visibilitychange", handleVisibilityChange);
    document.addEventListener("pointerdown", handleActivity, { passive: true });
    document.addEventListener("keydown", handleActivity);
    window.addEventListener("focus", handleVisibilityChange);

    return () => {
      active = false;
      subscribed = false;
      window.clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      document.removeEventListener("pointerdown", handleActivity);
      document.removeEventListener("keydown", handleActivity);
      window.removeEventListener("focus", handleVisibilityChange);
      setOnlineIds(new Set());
      setLastSeenAtById({});
      if (channel) {
        void supabase.removeChannel(channel).catch((error: unknown) => {
          console.warn("Could not close the online presence channel cleanly.", error);
        });
      }
    };
  }, [user?.id]);

  useEffect(() => {
    const pendingExpiry = Object.entries(lastSeenAtById)
      .filter(([id, seenAt]) => !onlineIds.has(id) && isRecentlyActive(seenAt, now))
      .map(([, seenAt]) => Date.parse(seenAt) + RECENT_WINDOW_MS + 1)
      .filter((timestamp) => Number.isFinite(timestamp))
      .sort((left, right) => left - right)[0];

    if (pendingExpiry === undefined) return;
    const timeout = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, pendingExpiry - Date.now())
    );
    return () => window.clearTimeout(timeout);
  }, [lastSeenAtById, now, onlineIds]);

  const value = useMemo(
    () => ({ onlineIds, lastSeenAtById, now }),
    [lastSeenAtById, now, onlineIds]
  );

  return <OnlinePresenceContext.Provider value={value}>{children}</OnlinePresenceContext.Provider>;
}
