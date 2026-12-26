'use client';

import { useEffect, useState } from "react";
import { AnimatePresence, MotionConfig } from "framer-motion";
import { usePathname } from "next/navigation";
import { useRouter } from "next/navigation";
import { AppLayout } from "@/components/layout/AppLayout";
import { StandaloneAdminLayout } from "@/components/layout/StandaloneAdminLayout";
import { NavigationFeedback } from "@/components/layout/NavigationFeedback";
import { AuthGateModal } from "@/components/auth/AuthGateModal";
import { OfflineSyncListener } from "@/components/common/OfflineSyncListener";
import { PWAInstallPrompt } from "@/components/common/PWAInstallPrompt";
import { SplashScreen } from "@/components/common/SplashScreen";
import { CommentDrawer } from "@/components/feed/CommentDrawer";
import { NotificationDrawer } from "@/components/notifications/NotificationDrawer";
import { NotificationListener } from "@/components/notifications/NotificationListener";
import { SEOHead } from "@/components/seo/SEOHead";
import { SetupGate } from "@/components/SetupGate";
import { ToastProvider, ToastViewport } from "@/components/ui/Toast";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { OnlinePresenceProvider } from "@/context/OnlinePresenceContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { isSupabaseConfigured } from "@/lib/supabase";
import { isCustomUsername } from "@/lib/username";
import { useGistStore } from "@/store/gistStore";
import { SPOTLIGHT_SCROLL_DIRECTION_EVENT, useScrollDirection } from "@/hooks/useScrollDirection";

const FULLSCREEN_PATHS = new Set([
  "/create",
  "/confessions/create",
  "/auth",
  "/onboarding",
  "/login",
  "/register",
  "/shoutouts/create",
]);

function RoutedApp({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { loading, user, profile } = useAuth();
  const isLegalPage = pathname === "/privacy" || pathname === "/terms";
  const isStandalonePanelRoute = pathname.startsWith("/admin") || pathname.startsWith("/vvip");
  const navigationHidden = useScrollDirection(pathname);
  const [spotlightNavigationHidden, setSpotlightNavigationHidden] = useState(false);
  const loadFeed = useGistStore((state) => state.loadFeed);
  const loadSchools = useGistStore((state) => state.loadSchools);
  const feedHasLoaded = useGistStore((state) => state.feedHasLoaded);
  const schoolsHasLoaded = useGistStore((state) => state.schoolsHasLoaded);
  useEffect(() => {
    if (isLegalPage || isStandalonePanelRoute || !isSupabaseConfigured || schoolsHasLoaded) return;
    if (pathname === "/schools") return;
    void loadSchools().catch((error: unknown) => {
      console.warn("Could not load school communities.", error);
    });
  }, [isLegalPage, isStandalonePanelRoute, loadSchools, pathname, schoolsHasLoaded]);

  useEffect(() => {
    if (isLegalPage || isStandalonePanelRoute || !isSupabaseConfigured || loading || feedHasLoaded) return;
    if (pathname === "/" || pathname === "/trending" || pathname === "/spotlight") return;
    void loadFeed().catch((error: unknown) => {
      console.warn("Could not load the feed.", error);
    });
  }, [feedHasLoaded, isLegalPage, isStandalonePanelRoute, loading, loadFeed, pathname]);

  useEffect(() => {
    if (loading) return;
    if (pathname === "/onboarding" && !user) {
      router.replace("/auth?mode=signup&returnTo=%2F");
      return;
    }
    const profileComplete = isCustomUsername(profile?.username, user?.email);
    if (pathname === "/onboarding" && user && profileComplete) {
      const requestedReturnTo = new URLSearchParams(window.location.search).get("returnTo");
      const returnTo = requestedReturnTo?.startsWith("/") && !requestedReturnTo.startsWith("//")
        ? requestedReturnTo
        : "/";
      router.replace(returnTo);
      return;
    }
    const isAuthRoute = ["/auth", "/login", "/register", "/onboarding"].includes(pathname);
    if (
      user &&
      profile &&
      !profileComplete &&
      !isLegalPage &&
      !isAuthRoute
    ) {
      const returnTo = `${pathname}${window.location.search}`;
      router.replace(`/onboarding?returnTo=${encodeURIComponent(returnTo)}`);
    }
  }, [isLegalPage, loading, pathname, profile, router, user]);

  useEffect(() => {
    const handleSpotlightScroll = (event: Event) => {
      setSpotlightNavigationHidden((event as CustomEvent<boolean>).detail);
    };
    window.addEventListener(SPOTLIGHT_SCROLL_DIRECTION_EVENT, handleSpotlightScroll);
    return () => window.removeEventListener(SPOTLIGHT_SCROLL_DIRECTION_EVENT, handleSpotlightScroll);
  }, []);

  useEffect(() => {
    setSpotlightNavigationHidden(false);
  }, [pathname]);

  if (!isSupabaseConfigured && !isLegalPage) return <SetupGate />;

  const fullscreen = FULLSCREEN_PATHS.has(pathname);
  const standaloneAuth = pathname === "/auth" || pathname === "/login" || pathname === "/register";
  const standaloneOnboarding = pathname === "/onboarding";
  const isHome = pathname === "/";
  const isSpotlight = pathname === "/spotlight";

  return (
    <MotionConfig reducedMotion="user">
      {!isLegalPage && !isStandalonePanelRoute && <NavigationFeedback />}
      {!isLegalPage && !isStandalonePanelRoute && <PWAInstallPrompt />}
      {!isLegalPage && !isStandalonePanelRoute && <SEOHead />}
      {!isLegalPage && !isStandalonePanelRoute && !loading && (
        <>
          <NotificationListener />
          <OfflineSyncListener />
          <AuthGateModal />
          <CommentDrawer />
          <NotificationDrawer />
          <ToastViewport />
        </>
      )}
      {isStandalonePanelRoute && <ToastViewport />}
      {isLegalPage ? (
        children
      ) : isStandalonePanelRoute ? (
        <StandaloneAdminLayout pathname={pathname}>{children}</StandaloneAdminLayout>
      ) : standaloneAuth || standaloneOnboarding ? (
        children
      ) : (
        <AppLayout
          headerHidden={false}
          bottomNavHidden={isSpotlight ? spotlightNavigationHidden : navigationHidden && isHome}
          fullscreen={fullscreen}
        >
          {children}
        </AppLayout>
      )}
      <AnimatePresence>
        {loading && !isLegalPage && !isStandalonePanelRoute && <SplashScreen key="startup-splash" />}
      </AnimatePresence>
    </MotionConfig>
  );
}

export function AppProviders({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    const registerServiceWorker = () => {
      void navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
        console.error("Could not register the offline image service worker.", error);
      });
    };

    if (document.readyState === "complete") {
      registerServiceWorker();
      return;
    }

    window.addEventListener("load", registerServiceWorker);
    return () => window.removeEventListener("load", registerServiceWorker);
  }, []);

  return (
    <ThemeProvider>
      <AuthProvider>
        <OnlinePresenceProvider>
          <ToastProvider>
            <RoutedApp>{children}</RoutedApp>
          </ToastProvider>
        </OnlinePresenceProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
