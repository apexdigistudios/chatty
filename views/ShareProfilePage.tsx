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
import { defaultAvatarUrl } from "@/lib/media";
import type { PublicProfile } from "@/types/models";
import { cloudflareMediaUrl } from "@/lib/mediaUrl";
import { PROFILE_SHARE_HOOKS } from "@/lib/profileShareContent";
import { inlineImagesForExport } from "@/lib/imageExport";

const PROFILE_ORIGIN = "https://www.gistme.online";

async function waitForCardAssets(card: HTMLElement): Promise<void> {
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
  const avatarSource = profile.avatarUrl?.trim() || defaultAvatarUrl(profile.username);
  const avatarUrl = `/api/profile-card/avatar?url=${encodeURIComponent(cloudflareMediaUrl(avatarSource))}`;
  const cardTitle = [profile.schoolName, profile.bio.trim()]
    .filter((value): value is string => Boolean(value))
    .join(" · ")
    .slice(0, 120);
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
        className="flex w-full max-w-[390px] flex-col items-center overflow-hidden rounded-[2rem] border border-white/10 bg-[#17151d] px-4 py-5 text-center shadow-[0_24px_70px_rgba(27,31,59,0.3)] sm:px-6"
      >
        <div className="mb-4 flex w-full max-w-[340px] items-center justify-between text-white">
          <span className="inline-flex items-center gap-1.5 text-xs font-black tracking-wide">
            <span className="size-2 rounded-full bg-brand" aria-hidden /> gist me
          </span>
          <span className="rounded-full border border-white/20 bg-white/5 px-2.5 py-1 text-[9px] font-extrabold uppercase tracking-wider">Student profile</span>
        </div>
        <ProfileCard
          avatarUrl={avatarUrl}
          miniAvatarUrl={avatarUrl}
          name={displayName}
          title={cardTitle}
          handle={profile.username}
          status={isOnline ? "Online" : "Offline"}
          statusColor={isOnline ? "#22c55e" : "#94a3b8"}
          contactText="View profile"
          onContactClick={() => window.open(profileUrl, "_blank", "noopener,noreferrer")}
          theme="dark"
          intro={false}
          className="w-full"
        />
        <div className="mt-4 flex w-full max-w-[340px] items-center gap-3 rounded-2xl border border-white/10 bg-white/5 p-3 text-left">
          <div className="flex size-24 shrink-0 items-center justify-center rounded-xl bg-white p-1.5">
            {qrCode ? (
              <img
                src={qrCode}
                alt={`QR code linking to ${profileUrl}`}
                loading="eager"
                className="size-full"
              />
            ) : (
              <div className="size-8 animate-pulse rounded-lg bg-slate-100" aria-label="Generating QR code" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="truncate text-sm font-black text-white">@{profile.username}</p>
              <VerifiedBadge
                isVerified={profile.isVerified === true}
                verifiedExpiresAt={profile.verifiedExpiresAt}
                verifiedTitle={profile.verifiedTitle}
              />
            </div>
            <p className="mt-1 text-[10px] font-semibold text-white/65">Scan to view profile</p>
            <ul className="mt-2 flex flex-col gap-1">
              {PROFILE_SHARE_HOOKS.map((hook) => (
                <li key={hook} className="flex items-start gap-1.5 text-[9px] font-bold leading-snug text-white/80">
                  <Check size={11} strokeWidth={3} className="mt-px shrink-0 text-emerald-400" aria-hidden />
                  <span>{hook}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-center gap-1.5 text-[9px] font-black uppercase tracking-[0.16em] text-violet-200">
          <Megaphone size={13} aria-hidden />
          Find your campus on Gist me
          <MessageCircle size={13} aria-hidden />
        </div>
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
