"use client";

import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { toPng } from "html-to-image";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  GraduationCap,
  MessageCircle,
  Megaphone,
  QrCode,
} from "lucide-react";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { VerifiedBadge } from "@/components/profile/VerifiedBadge";
import ProfileCard from "@/components/profile/ProfileCard";
import { useOnlineStatus } from "@/context/OnlinePresenceContext";
import type { PublicProfile } from "@/types/models";
import { cloudflareMediaUrl } from "@/lib/mediaUrl";
import { PROFILE_SHARE_HOOKS } from "@/lib/profileShareContent";
import { inlineImagesForExport } from "@/lib/imageExport";

const PROFILE_ORIGIN = "https://www.gistme.online";

async function waitForCardAssets(card: HTMLElement): Promise<void> {
  const { width, height } = card.getBoundingClientRect();
  if (!width || !height) throw new Error("The profile card is not ready to export.");
  await document.fonts.ready;
  await Promise.all(
    Array.from(card.querySelectorAll("img")).map((image) => image.decode())
  );
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

export function ShareProfilePage({
  profile,
  error,
}: {
  profile: PublicProfile | null;
  error?: string | null;
}) {
  const { toast } = useToast();
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [avatarLoadFailed, setAvatarLoadFailed] = useState(false);
  const [schoolCrestLoadFailed, setSchoolCrestLoadFailed] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const isOnline = useOnlineStatus(profile?.id);
  const profileUrl = profile
    ? `${PROFILE_ORIGIN}/profile/${encodeURIComponent(profile.username)}`
    : "";

  useEffect(() => {
    let active = true;
    if (!profileUrl) {
      setQrCode(null);
      return;
    }
    void QRCode.toDataURL(profileUrl, {
      errorCorrectionLevel: "H",
      margin: 2,
      width: 280,
      color: { dark: "#111827", light: "#FFFFFF" },
    }).then((dataUrl) => {
      if (active) setQrCode(dataUrl);
    }).catch((cause: unknown) => {
      console.error("Could not generate the profile QR code.", cause);
      if (active) toast("The QR code could not be generated. Try again shortly.", "danger");
    });
    return () => {
      active = false;
    };
  }, [profileUrl, toast]);

  useEffect(() => {
    setAvatarLoadFailed(false);
    setSchoolCrestLoadFailed(false);
  }, [profile?.avatarUrl, profile?.id, profile?.schoolCrest]);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(profileUrl);
      toast("Profile link copied.", "success");
    } catch (cause) {
      console.error("Could not copy the profile link.", cause);
      toast("Could not copy the profile link.", "danger");
    }
  };

  const downloadCard = async () => {
    const card = cardRef.current;
    if (!profile || !card || downloading || !qrCode) return;
    setDownloading(true);
    let restoreImages: (() => void) | null = null;
    const tiltCard = card.querySelector<HTMLElement>(".profile-card");
    tiltCard?.classList.add("profile-card--exporting");
    try {
      restoreImages = await inlineImagesForExport(card);
      await waitForCardAssets(card);
      const dataUrl = await toPng(card, { cacheBust: true, pixelRatio: 2 });
      const link = document.createElement("a");
      link.download = `gistme-profile-${profile.username.replace(/[^a-zA-Z0-9_-]/g, "") || "student"}.png`;
      link.href = dataUrl;
      link.click();
      toast("Profile card downloaded.", "success");
    } catch (cause) {
      console.error("Could not export the profile card.", cause);
      toast("Could not download the profile card. Please try again.", "danger");
    } finally {
      restoreImages?.();
      tiltCard?.classList.remove("profile-card--exporting");
      setDownloading(false);
    }
  };

  if (!profile) {
    return (
      <main className="mx-auto w-full max-w-xl px-4 py-10 sm:px-6">
        <div className="rounded-3xl border-2 border-line bg-card p-6 text-center shadow-sm">
          <QrCode size={28} className="mx-auto text-brand-deep" aria-hidden />
          <h1 className="mt-3 text-lg font-black text-ink">Profile unavailable</h1>
          <p className="mt-1 text-sm font-semibold text-ink-muted">{error ?? "This profile could not be found."}</p>
          <Link to="/explore" className="mt-5 inline-flex items-center gap-2 text-sm font-extrabold text-brand-deep hover:underline">
            <ArrowLeft size={16} aria-hidden /> Back to Explore
          </Link>
        </div>
      </main>
    );
  }

  const displayName = profile.fullName?.trim() || profile.username;
  const storedAvatarUrl = profile.avatarUrl?.trim() ?? "";
  const avatarIsGenerated = /api\.dicebear\.com\/9\.x\/notionists\/svg/i.test(storedAvatarUrl);
  const avatarUrl = storedAvatarUrl && !avatarIsGenerated
    ? `/api/profile-card/avatar?url=${encodeURIComponent(cloudflareMediaUrl(storedAvatarUrl))}`
    : null;
  const schoolCrestUrl = profile.schoolCrest?.trim()
    ? `/api/profile-card/avatar?url=${encodeURIComponent(cloudflareMediaUrl(profile.schoolCrest))}`
    : null;
  const nameParts = displayName.trim().split(/\s+/).filter(Boolean);
  const initials = (
    nameParts.length > 1
      ? nameParts.slice(0, 2).map((part) => part[0]).join("")
      : (nameParts[0] || profile.username).slice(0, 2)
  ).toUpperCase();
  const message = `Check out ${displayName}'s profile on Gist me! ${profileUrl}`;

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pb-12 pt-5 sm:px-6 sm:pt-8">
      <div className="mb-5 flex w-full items-center">
        <Link
          to={`/profile/${encodeURIComponent(profile.username)}`}
          aria-label="Back to profile"
          className="inline-flex size-11 items-center justify-center rounded-full border-2 border-line bg-card text-ink shadow-sm transition hover:border-brand hover:text-brand-deep focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-soft"
        >
          <ArrowLeft size={19} aria-hidden />
        </Link>
        <div className="ml-3">
          <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-brand-deep">Profile sharing</p>
          <h1 className="text-lg font-black text-ink">{displayName}&apos;s share card</h1>
        </div>
      </div>

      <section
        ref={cardRef}
        aria-label={`${displayName}'s QR profile card`}
        className="w-full max-w-[390px]"
      >
        <ProfileCard
          theme="light"
          backdropColor="#ffffff"
          holo={0.14}
          glare={0.2}
          tiltStrength={7}
          parallax={3}
          intro={false}
        >
          <div className="overflow-hidden rounded-[1.75rem] bg-white text-center shadow-[0_22px_55px_rgba(53,38,103,0.18)]">
            <header className="flex h-[188px] items-start justify-between bg-gradient-to-br from-brand-deep via-indigo-700 to-violet-600 px-6 pt-5 text-white">
              <span className="inline-flex items-center gap-2 text-sm font-black tracking-wide">
                <span className="size-2.5 rounded-full bg-white" aria-hidden />
                gist me
              </span>
              <span className="rounded-full border border-white/45 bg-white/10 px-3 py-1.5 text-[9px] font-extrabold tracking-[0.12em]">
                STUDENT PROFILE
              </span>
            </header>

            <div className="relative -mt-[58px] flex flex-col items-center px-5 pb-6">
              <div className="relative size-28 shrink-0 overflow-hidden rounded-full border-[5px] border-white bg-gradient-to-br from-brand-deep to-violet-600 shadow-[0_5px_18px_rgba(49,34,101,0.25)]">
                {avatarUrl && !avatarLoadFailed ? (
                  <img
                    crossOrigin="anonymous"
                    src={avatarUrl}
                    alt={`${displayName}'s profile`}
                    loading="eager"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => {
                      console.error(`Could not load the configured avatar for @${profile.username}.`);
                      setAvatarLoadFailed(true);
                    }}
                    className="absolute inset-0 size-full object-cover"
                  />
                ) : (
                  <span className="absolute inset-0 flex items-center justify-center text-3xl font-black text-white" aria-label={`${displayName} initials`}>
                    {initials}
                  </span>
                )}
                {isOnline && (
                  <span className="absolute bottom-1 right-1 size-4 rounded-full border-[3px] border-white bg-[#22c55e] shadow-sm" title="Online now">
                    <span className="sr-only">Online now</span>
                  </span>
                )}
              </div>

              <h2 className="mt-3 flex max-w-full flex-wrap items-center justify-center gap-1.5 text-xl font-black tracking-tight text-slate-950">
                <span className="break-words">{displayName}</span>
                <VerifiedBadge
                  isVerified={profile.isVerified === true}
                  verifiedExpiresAt={profile.verifiedExpiresAt}
                  verifiedTitle={profile.verifiedTitle}
                />
              </h2>
              <p className="mt-1 inline-flex max-w-full flex-wrap items-center justify-center gap-2 text-sm font-bold text-slate-500">
                <span className="break-all">@{profile.username}</span>
                {isOnline && <span className="size-2 shrink-0 rounded-full bg-[#22c55e]" aria-label="Online" title="Online now" />}
              </p>
              {profile.schoolName && (
                <span className="mt-3 inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-full bg-violet-50 px-3.5 py-1.5 text-xs font-extrabold text-indigo-900 ring-1 ring-violet-100">
                  <span className="flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white/80">
                    {schoolCrestUrl && !schoolCrestLoadFailed ? (
                      <img
                        crossOrigin="anonymous"
                        src={schoolCrestUrl}
                        alt=""
                        loading="eager"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={() => {
                          console.error(`Could not load the school crest for ${profile.schoolName}.`);
                          setSchoolCrestLoadFailed(true);
                        }}
                        className="size-full rounded-full object-cover"
                      />
                    ) : (
                      <GraduationCap size={15} aria-hidden />
                    )}
                  </span>
                  <span className="min-w-0 break-words text-center">{profile.schoolName}</span>
                </span>
              )}

              <div className="mt-5 flex size-[220px] items-center justify-center rounded-2xl border border-slate-200 bg-white p-2 shadow-[inset_0_1px_4px_rgba(15,23,42,0.06)]">
                {qrCode ? (
                  <img
                    src={qrCode}
                    alt={`QR code linking to ${profileUrl}`}
                    loading="eager"
                    decoding="async"
                    className="size-[204px]"
                  />
                ) : (
                  <div className="size-8 animate-pulse rounded-lg bg-slate-100" aria-label="Generating QR code" />
                )}
              </div>
              <p className="mt-2 text-xs font-bold text-slate-500">Scan to view profile</p>

              <ul className="mt-5 flex w-full max-w-[300px] flex-col gap-2 text-left">
                {PROFILE_SHARE_HOOKS.map((hook) => (
                  <li key={hook} className="flex items-start gap-2 text-[11px] font-extrabold leading-snug text-slate-700">
                    <Check size={14} strokeWidth={3} className="mt-px shrink-0 text-emerald-600" aria-hidden />
                    <span>{hook}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-5 flex items-center justify-center gap-2 text-[10px] font-black uppercase tracking-[0.14em] text-indigo-800">
                <Megaphone size={14} aria-hidden />
                <span>Find your campus on Gist me</span>
                <MessageCircle size={14} aria-hidden />
              </div>
            </div>
          </div>
        </ProfileCard>
      </section>

      <Button
        type="button"
        variant="primary"
        size="lg"
        fullWidth
        loading={downloading}
        disabled={!qrCode}
        onClick={() => void downloadCard()}
        leftIcon={<Download size={18} aria-hidden />}
        className="mt-4 w-full max-w-[390px]"
      >
        Download Card
      </Button>

      <div className="mt-5 grid w-full max-w-[390px] grid-cols-2 gap-3">
        <a
          href={`https://wa.me/?text=${encodeURIComponent(message)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-[#25D366] px-3 text-xs font-extrabold text-white shadow-[0_4px_0_#1caa50] transition hover:-translate-y-0.5 active:translate-y-0.5 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-green-200"
        >
          <MessageCircle size={17} aria-hidden /> Share to WhatsApp
        </a>
        <Button
          type="button"
          variant="outline"
          onClick={() => void copyLink()}
          className="min-h-12 rounded-2xl px-3 text-xs"
          leftIcon={<Copy size={16} aria-hidden />}
        >
          Copy Link
        </Button>
      </div>
      <p className="mt-3 flex items-center gap-1.5 text-[10px] font-semibold text-ink-muted">
        <Check size={12} className="text-success" aria-hidden /> QR code opens your public profile
        <a href={profileUrl} target="_blank" rel="noopener noreferrer" aria-label="Open profile link" className="ml-1 text-brand-deep hover:underline">
          <ExternalLink size={12} aria-hidden />
        </a>
      </p>
    </main>
  );
}
