'use client';

import { useEffect, useRef, useState } from "react";
import { toBlob } from "html-to-image";
import { ArrowLeft, Copy, Download, Share2 } from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { ConfessionCardFrame } from "@/components/share/ConfessionCardFrame";
import { copyShareLink } from "@/lib/shareLinks";
import {
  CONFESSION_CARD_EXPORT_HEIGHT,
  CONFESSION_CARD_EXPORT_WIDTH,
} from "@/lib/confession-themes";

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

  useEffect(() => {
    let active = true;
    setBusy(true);
    setCardBlob(null);
    const node = cardRef.current;
    if (!node) {
      setBusy(false);
      return;
    }

    void (async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
      return toBlob(node, {
        pixelRatio: 1,
        width: CONFESSION_CARD_EXPORT_WIDTH,
        height: CONFESSION_CARD_EXPORT_HEIGHT,
        cacheBust: false,
        style: { transform: "none" },
      });
    })().then((blob) => {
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

    const anchor = document.createElement("a");
    if ("download" in anchor) {
      let objectUrl: string | null = null;
      try {
        objectUrl = URL.createObjectURL(cardBlob);
        anchor.href = objectUrl;
        anchor.download = "gistme-confession.png";
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
      } catch (error) {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        console.error("Could not download confession card.", error);
        toast("Could not download the card. Try sharing it instead.", "danger");
        return;
      } finally {
        anchor.remove();
      }
      if (objectUrl) window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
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
      toast("Downloads are not supported on this device.", "danger");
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
        <ConfessionCardFrame
          content={data.content}
          bgStyle={data.bgStyle}
          category={data.category}
          schoolName={data.schoolName}
          className="shadow-xl"
        />

        <ConfessionCardFrame
          captureRef={cardRef}
          content={data.content}
          bgStyle={data.bgStyle}
          category={data.category}
          schoolName={data.schoolName}
          mode="export"
          ariaHidden
        />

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
