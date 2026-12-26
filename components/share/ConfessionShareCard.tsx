'use client';

import { useEffect, useRef, useState } from "react";
import { toBlob } from "html-to-image";
import { ArrowLeft, Copy, Download, Share2 } from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { copyShareLink } from "@/lib/shareLinks";
import {
  getConfessionTheme,
  getConfessionTypography,
} from "@/lib/confession-themes";
import { confessionCategoryLabel } from "@/types/models";

export interface ConfessionShareCardData {
  content: string;
  url: string;
  bgStyle?: string | null;
  category: string;
  schoolName?: string | null;
  title: string;
}

export function ConfessionShareCard({
  data,
  onBack,
}: {
  data: ConfessionShareCardData;
  onBack: () => void;
}) {
  const { toast } = useToast();
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardBlob, setCardBlob] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(true);
  const theme = getConfessionTheme(data.bgStyle);
  const typography = getConfessionTypography(data.content);

  useEffect(() => {
    let active = true;
    setBusy(true);
    setCardBlob(null);
    const node = cardRef.current;
    if (!node) {
      setBusy(false);
      return;
    }

    void document.fonts.ready.then(() => toBlob(node, { pixelRatio: 2, cacheBust: false })).then((blob) => {
      if (!blob) throw new Error("Could not export the confession card.");
      if (active) setCardBlob(blob);
    }).catch((error: unknown) => {
      console.error("Could not export confession card.", error);
      if (active) toast("Could not render the card on this device.", "danger");
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => {
      active = false;
    };
  }, [data.bgStyle, data.category, data.content, data.schoolName, toast]);

  const copyLink = async () => {
    try {
      await copyShareLink(data.url);
      toast("Confession link copied.", "success");
    } catch (error) {
      toast("Could not copy the confession link.", "danger");
      console.error("Could not copy confession link.", error);
    }
  };

  const downloadCard = async () => {
    if (!cardBlob) {
      toast("The card is still being prepared.", "brand");
      return;
    }
    const file = new File([cardBlob], "gistme-confession.png", { type: "image/png" });
    try {
      if (typeof navigator.share === "function" &&
        typeof navigator.canShare === "function" &&
        navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: data.title });
        return;
      }
      const objectUrl = URL.createObjectURL(cardBlob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `gistme-confession-${Date.now()}.png`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("Could not download confession card.", error);
      toast("Could not download the card. Try sharing it instead.", "danger");
    }
  };

  const shareCard = async () => {
    if (!cardBlob) {
      toast("The card is still being prepared.", "brand");
      return;
    }
    const file = new File([cardBlob], "gistme-confession.png", { type: "image/png" });
    try {
      if (typeof navigator.share === "function" &&
        typeof navigator.canShare === "function" &&
        navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: data.title,
          text: "An anonymous confession on Gist me",
          url: data.url,
        });
        return;
      }
      await copyLink();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("Could not share confession card.", error);
      toast("Could not share the card. Copy the confession link instead.", "danger");
    }
  };

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-5 sm:px-6 sm:py-8">
      <button type="button" onClick={onBack} className="mb-5 inline-flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm font-extrabold text-ink-muted hover:bg-page hover:text-ink">
        <ArrowLeft size={17} aria-hidden /> Back to confession
      </button>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.8fr)] lg:items-start">
        <div
          ref={cardRef}
          data-confession-card
          aria-label="Confession card preview"
          className="mx-auto flex aspect-[4/5] w-full max-w-[420px] flex-col items-center justify-between rounded-3xl text-center shadow-xl"
          style={{
            background: theme.background,
            color: theme.textColor,
            padding: typography.padding,
            fontFamily: "Nunito, sans-serif",
          }}
        >
          <div className="flex w-full flex-wrap justify-center gap-2">
            <span className={`rounded-full px-3 py-1 text-[10px] font-extrabold ring-1 ${theme.badgeStyle}`}>
              {confessionCategoryLabel(data.category)}
            </span>
            {data.schoolName && (
              <span className={`rounded-full px-3 py-1 text-[10px] font-extrabold ring-1 ${theme.badgeStyle}`}>
                {data.schoolName}
              </span>
            )}
          </div>
          <p
            className="w-full whitespace-pre-wrap break-words font-extrabold leading-snug"
            style={{ fontSize: typography.fontSize }}
          >
            {data.content}
          </p>
          <span className="text-[10px] font-extrabold tracking-[0.2em] opacity-65">GIST ME</span>
        </div>

        <section className="rounded-3xl border-2 border-line bg-card p-4 sm:p-5">
          <h1 className="text-xl font-black text-ink">Your confession card</h1>
          <p className="mt-1 text-xs font-semibold text-ink-muted">The card uses the background you picked when posting.</p>
          <div className="mt-5 grid grid-cols-2 gap-2">
            <button type="button" disabled={busy} onClick={() => void downloadCard()} className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-violet-700 px-2 text-xs font-extrabold text-white disabled:opacity-50">
              <Download size={14} aria-hidden /> Download card
            </button>
            <button type="button" disabled={busy} onClick={() => void shareCard()} className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border-2 border-violet-700 px-2 text-xs font-extrabold text-violet-800 hover:bg-violet-50 disabled:opacity-50">
              <Share2 size={14} aria-hidden /> Share card
            </button>
          </div>
          <button type="button" onClick={() => void copyLink()} className="mt-2 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border-2 border-line px-2 text-xs font-extrabold hover:bg-page">
            <Copy size={14} aria-hidden /> Copy confession link
          </button>
        </section>
      </div>
    </main>
  );
}
