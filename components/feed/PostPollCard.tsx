"use client";

import { useEffect, useRef, useState } from "react";
import { toBlob } from "html-to-image";
import { motion } from "framer-motion";
import { Camera, Check, Clock3, Download, Loader2, Share2, X } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useAuthGateStore } from "@/store/authGateStore";
import { castPollVote, fetchPollsForPosts } from "@/services/pollsService";
import { inlineImagesForExport } from "@/lib/imageExport";
import { cloudflareMediaUrl } from "@/lib/mediaUrl";
import { supabase } from "@/lib/supabase";
import { celebrateSuccess } from "@/lib/celebrations";
import type { PostPoll } from "@/types/models";
import { useToast } from "@/components/ui/Toast";
import { springs } from "@/theme/tokens";

const POLL_LIFETIME_MS = 24 * 60 * 60 * 1000;

function waitForSnapshotPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      window.setTimeout(() => requestAnimationFrame(() => resolve()), 100);
    });
  });
}

export function PostPollCard({
  postId,
  poll,
  schoolName,
  schoolCrestUrl,
}: {
  postId: string;
  poll: PostPoll;
  schoolName: string;
  schoolCrestUrl: string | null;
}) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const openAuthGate = useAuthGateStore((state) => state.openAuthGate);
  const { toast } = useToast();
  const [results, setResults] = useState(poll);
  const [submitting, setSubmitting] = useState(false);
  const [snapshotBusy, setSnapshotBusy] = useState(false);
  const [snapshotPreviewOpen, setSnapshotPreviewOpen] = useState(false);
  const [snapshotBlob, setSnapshotBlob] = useState<Blob | null>(null);
  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(null);
  const [snapshotImageReady, setSnapshotImageReady] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [snapshotAttempt, setSnapshotAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const snapshotRef = useRef<HTMLDivElement>(null);
  const expiresAt = Date.parse(poll.createdAt) + POLL_LIFETIME_MS;
  const remainingMs = Math.max(0, expiresAt - now);
  const remainingMinutes = Math.ceil(remainingMs / 60_000);
  const countdown = remainingMinutes >= 60
    ? `Disappears in ${Math.floor(remainingMinutes / 60)}h ${remainingMinutes % 60}m`
    : remainingMinutes > 0
      ? `Disappears in ${remainingMinutes}m`
      : "Poll expired";

  useEffect(() => {
    if (!snapshotBlob) {
      setSnapshotUrl(null);
      setSnapshotImageReady(false);
      return;
    }
    setSnapshotImageReady(false);
    const url = URL.createObjectURL(snapshotBlob);
    setSnapshotUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [snapshotBlob]);

  useEffect(() => {
    setResults(poll);
  }, [poll]);

  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [poll.createdAt]);

  useEffect(() => {
    const channel = supabase
      .channel(`poll-results:${poll.id}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "poll_options",
          filter: `poll_id=eq.${poll.id}`,
        },
        (payload) => {
          const optionId = payload.new.id;
          const voteCount = payload.new.vote_count;
          if (typeof optionId !== "string" || typeof voteCount !== "number") return;
          setResults((current) => {
            const options = current.options.map((option) =>
              option.id === optionId ? { ...option, voteCount } : option
            );
            return {
              ...current,
              options,
              totalVotes: options.reduce((total, option) => total + option.voteCount, 0),
            };
          });
        }
      )
      .subscribe((status, error) => {
        if ((status === "CHANNEL_ERROR" || status === "TIMED_OUT") && error) {
          console.error("Could not subscribe to live poll results.", error);
        }
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [poll.id]);

  useEffect(() => {
    let active = true;
    if (!userId) {
      setResults((current) => ({ ...current, votedOptionId: null }));
      return;
    }
    void fetchPollsForPosts([postId], userId)
      .then((polls) => {
        const refreshed = polls.get(postId);
        if (active && refreshed) setResults(refreshed);
      })
      .catch((error: unknown) => {
        console.error("Could not load the viewer's poll vote.", error);
      });
    return () => {
      active = false;
    };
  }, [postId, userId]);

  const vote = async (optionId: string) => {
    if (!user) {
      openAuthGate({
        title: "Vote in this poll",
        speech: "Create your student pass to share your opinion with your campus.",
        outfit: "shs_welcome",
      });
      return;
    }
    if (submitting) return;

    const previous = results;
    const selectedOption = previous.options.find((option) => option.id === optionId);
    if (!selectedOption) return;
    setSubmitting(true);
    setResults({
      ...previous,
      votedOptionId: optionId,
      totalVotes: previous.votedOptionId ? previous.totalVotes : previous.totalVotes + 1,
      options: previous.options.map((option) => ({
        ...option,
        voteCount: option.voteCount +
          (option.id === optionId ? 1 : 0) -
          (option.id === previous.votedOptionId ? 1 : 0),
      })),
    });

    try {
      const updated = await castPollVote(poll.id, optionId);
      setResults(updated);
      celebrateSuccess();
    } catch (error) {
      setResults(previous);
      console.error("Could not cast a poll vote.", error);
      toast(error instanceof Error ? error.message : "Could not cast your vote.", "danger");
    } finally {
      setSubmitting(false);
    }
  };

  const showResults = Boolean(results.votedOptionId);

  const downloadSnapshot = (blob: Blob) => {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `gistme-poll-${postId}.png`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  };

  useEffect(() => {
    if (!snapshotPreviewOpen) return;
    let active = true;
    let restoreImages: (() => void) | null = null;
    const restore = () => {
      restoreImages?.();
      restoreImages = null;
    };

    const generatePreview = async () => {
      setSnapshotBusy(true);
      setSnapshotBlob(null);
      setSnapshotError(null);
      try {
        await document.fonts.ready;
        await waitForSnapshotPaint();
        const card = snapshotRef.current;
        if (!card) throw new Error("The poll snapshot preview is not ready.");
        const bounds = card.getBoundingClientRect();
        if (bounds.width <= 0 || bounds.height <= 0) {
          throw new Error("The poll snapshot preview is not visible yet.");
        }

        restoreImages = await inlineImagesForExport(card);
        await waitForSnapshotPaint();
        if (!active) return;
        const paintedBounds = card.getBoundingClientRect();
        if (paintedBounds.width <= 0 || paintedBounds.height <= 0) {
          throw new Error("The poll snapshot preview could not be rendered.");
        }

        const blob = await toBlob(card, { cacheBust: true, pixelRatio: 2 });
        if (!blob) throw new Error("Could not render the poll snapshot.");
        if (active) setSnapshotBlob(blob);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not create the poll snapshot.";
        if (active) {
          setSnapshotError(message);
          toast(message, "danger");
        }
      } finally {
        restore();
        if (active) setSnapshotBusy(false);
      }
    };

    void generatePreview();
    return () => {
      active = false;
      restore();
    };
  }, [postId, results, schoolCrestUrl, schoolName, snapshotAttempt, snapshotPreviewOpen, toast]);

  const openSnapshotPreview = () => {
    setSnapshotBlob(null);
    setSnapshotError(null);
    setSnapshotPreviewOpen(true);
  };

  const closeSnapshotPreview = () => {
    setSnapshotPreviewOpen(false);
    setSnapshotBlob(null);
    setSnapshotImageReady(false);
    setSnapshotError(null);
    setSnapshotBusy(false);
  };

  useEffect(() => {
    if (!snapshotPreviewOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSnapshotPreviewOpen(false);
        setSnapshotBlob(null);
        setSnapshotImageReady(false);
        setSnapshotError(null);
        setSnapshotBusy(false);
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [snapshotPreviewOpen]);

  useEffect(() => {
    if (Number.isFinite(expiresAt) && remainingMs > 0) return;
    setSnapshotPreviewOpen(false);
    setSnapshotBlob(null);
    setSnapshotImageReady(false);
    setSnapshotError(null);
    setSnapshotBusy(false);
  }, [expiresAt, remainingMs]);

  const shareSnapshot = async () => {
    if (!snapshotBlob) return;
    const file = new File([snapshotBlob], `gistme-poll-${postId}.png`, { type: "image/png" });
    if (
      typeof navigator.share !== "function" ||
      (typeof navigator.canShare === "function" && !navigator.canShare({ files: [file] }))
    ) {
      toast("Image sharing is not available on this device. You can download the snapshot instead.", "info");
      return;
    }

    try {
      await navigator.share({ files: [file], title: "GistMe Poll Snapshot", text: schoolName });
      toast("Poll snapshot shared.", "success");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("Could not share the poll snapshot.", error);
      toast("Could not open the share sheet. Please try again.", "danger");
    }
  };

  if (!Number.isFinite(expiresAt) || remainingMs === 0) return null;

  return (
    <>
    <section className="mt-3 rounded-2xl border border-line bg-card p-3" aria-label="Poll">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-extrabold leading-snug text-ink">{results.question}</h3>
        <span
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-page px-2 py-1 text-[9px] font-bold tabular-nums text-ink-muted"
          aria-label={`Poll ${countdown.toLowerCase()}`}
          title="Polls expire 24 hours after posting"
        >
          <Clock3 size={11} aria-hidden />
          {countdown}
        </span>
      </div>
      <div className="mt-3 space-y-2">
        {results.options.map((option) => {
          const percentage = results.totalVotes > 0
            ? Math.round((option.voteCount / results.totalVotes) * 100)
            : 0;
          const selected = results.votedOptionId === option.id;
          return (
            <motion.button
              key={option.id}
              type="button"
              onClick={() => void vote(option.id)}
              disabled={submitting}
              aria-pressed={selected}
              whileHover={!submitting ? { scale: 1.01 } : undefined}
              whileTap={!submitting ? { scale: 0.98 } : undefined}
              transition={springs.snappy}
              className={`relative flex min-h-11 w-full items-center overflow-hidden rounded-xl bg-page px-3 text-left transition-colors disabled:cursor-wait ${
                selected
                  ? "border-2 border-brand bg-brand-wash shadow-sm"
                  : "border border-line hover:border-brand-soft"
              }`}
            >
              {showResults && (
                <motion.span
                  initial={false}
                  animate={{ width: `${percentage}%` }}
                  transition={{ type: "spring", stiffness: 120, damping: 20 }}
                  className={`absolute inset-y-0 left-0 rounded-lg ${selected ? "bg-brand-soft" : "bg-line/70"}`}
                  aria-hidden
                />
              )}
              <span className={`relative z-10 flex min-w-0 flex-1 items-center gap-2 text-xs ${selected ? "font-black text-brand-deep" : "font-bold text-ink"}`}>
                {selected ? (
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-brand text-brand-contrast shadow-sm">
                    <Check size={12} strokeWidth={3.5} aria-label="Your vote" />
                  </span>
                ) : <span className="size-5 shrink-0" />}
                <span className="truncate">{option.text}</span>
              </span>
              {showResults && (
                <span className={`relative z-10 ml-2 shrink-0 text-[10px] font-extrabold tabular-nums ${selected ? "text-brand-deep" : "text-ink-muted"}`}>
                  {percentage}%
                </span>
              )}
            </motion.button>
          );
        })}
      </div>
      <p className="mt-2 flex items-center gap-1.5 text-[10px] font-semibold text-ink-muted" aria-live="polite">
        {submitting && <Loader2 size={12} className="animate-spin" aria-hidden />}
        {results.totalVotes.toLocaleString()} {results.totalVotes === 1 ? "vote" : "votes"}
        {results.votedOptionId && " · You can change your vote"}
      </p>
      <button
        type="button"
        onClick={openSnapshotPreview}
        disabled={snapshotBusy || snapshotPreviewOpen}
        className="mt-2 inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 text-xs font-extrabold text-violet-800 transition hover:bg-violet-100 disabled:cursor-wait disabled:opacity-60"
      >
        {snapshotBusy
          ? <Loader2 size={14} className="animate-spin" aria-hidden />
          : <Camera size={14} aria-hidden />}
        {snapshotBusy ? "Preparing snapshot…" : "Snapshot"}
      </button>
    </section>
    {snapshotPreviewOpen && (
      <div
        className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-5"
        role="presentation"
        onClick={(event) => {
          if (event.target === event.currentTarget) closeSnapshotPreview();
        }}
      >
        <section
          role="dialog"
          aria-modal="true"
          aria-labelledby={`poll-snapshot-title-${postId}`}
          className="flex h-[min(94dvh,900px)] w-full max-w-xl flex-col overflow-hidden rounded-3xl border-2 border-line bg-card shadow-2xl"
        >
          <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <div className="min-w-0">
              <h2 id={`poll-snapshot-title-${postId}`} className="text-base font-black text-ink">Poll snapshot preview</h2>
              <p className="text-xs font-semibold text-ink-muted">Review your image before sharing or saving it.</p>
            </div>
            <button
              type="button"
              onClick={closeSnapshotPreview}
              aria-label="Close snapshot preview"
              className="flex size-10 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-page"
            >
              <X size={18} aria-hidden />
            </button>
          </header>

          <div className="relative min-h-0 flex-1 overflow-y-auto bg-violet-50/70 p-3 sm:p-5">
            {snapshotBlob && snapshotUrl ? (
              <img
                src={snapshotUrl}
                alt="Preview of the GistMe poll snapshot"
                className="mx-auto h-auto max-h-full w-full max-w-[390px] rounded-xl object-contain shadow-xl"
                onLoad={(event) => {
                  void event.currentTarget.decode()
                    .then(() => setSnapshotImageReady(true))
                    .catch(() => setSnapshotError("The generated snapshot preview could not be decoded."));
                }}
                onError={() => setSnapshotError("The generated snapshot preview could not be displayed.")}
              />
            ) : (
              <div
                ref={snapshotRef}
                className="mx-auto w-full max-w-[390px] bg-[#f5f3ff] p-5 font-sans shadow-xl"
              >
                <div className="overflow-hidden rounded-[26px] border border-violet-100 bg-white shadow-xl">
                  <div className="bg-gradient-to-r from-violet-700 via-indigo-700 to-fuchsia-700 px-5 py-4 text-white">
                    <p className="text-[11px] font-black uppercase tracking-[0.2em]">GistMe · Poll Snapshot</p>
                  </div>
                  <div className="p-5">
                    <div className="mb-5 flex items-center gap-3">
                      <span className="relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-violet-50 text-xs font-black text-violet-800">
                        {schoolName.slice(0, 3).toUpperCase()}
                        {schoolCrestUrl && (
                          <img
                            src={`/api/profile-card/avatar?url=${encodeURIComponent(cloudflareMediaUrl(schoolCrestUrl))}`}
                            alt=""
                            crossOrigin="anonymous"
                            loading="eager"
                            onError={(event) => {
                              event.currentTarget.style.display = "none";
                            }}
                            className="absolute inset-0 size-full object-cover"
                          />
                        )}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[10px] font-black uppercase tracking-wider text-violet-700">School poll</span>
                        <span className="block truncate text-sm font-extrabold text-slate-800">{schoolName}</span>
                      </span>
                    </div>
                    <h2 className="text-xl font-black leading-snug text-slate-950">{results.question}</h2>
                    <div className="mt-5 space-y-3">
                      {results.options.map((option) => {
                        const percentage = results.totalVotes > 0
                          ? Math.round((option.voteCount / results.totalVotes) * 100)
                          : 0;
                        return (
                          <div key={option.id}>
                            <div className="mb-1.5 flex items-center justify-between gap-3 text-xs">
                              <span className="truncate font-bold text-slate-800">{option.text}</span>
                              <span className="shrink-0 font-black tabular-nums text-violet-800">{percentage}%</span>
                            </div>
                            <div className="h-2.5 overflow-hidden rounded-full bg-violet-100">
                              <div className="h-full rounded-full bg-gradient-to-r from-violet-600 to-fuchsia-500" style={{ width: `${percentage}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-4">
                      <span className="text-xs font-bold text-slate-500">Total votes</span>
                      <span className="text-sm font-black tabular-nums text-slate-950">{results.totalVotes.toLocaleString()}</span>
                    </div>
                    <p className="mt-4 text-center text-[10px] font-black uppercase tracking-[0.18em] text-violet-700">gistme.online</p>
                  </div>
                </div>
              </div>
            )}

            {(snapshotBusy || (snapshotBlob && !snapshotImageReady)) && (
              <div className="absolute right-5 top-5 inline-flex items-center gap-2 rounded-full bg-slate-950/85 px-3 py-2 text-xs font-bold text-white shadow-lg" role="status">
                <Loader2 size={14} className="animate-spin" aria-hidden />
                Preparing preview…
              </div>
            )}
            {snapshotError && (
              <div className="absolute inset-x-5 bottom-5 flex items-center gap-3 rounded-2xl border border-danger-soft bg-card p-3 shadow-lg" role="alert">
                <p className="min-w-0 flex-1 text-xs font-semibold text-danger-deep">{snapshotError}</p>
                <button
                  type="button"
                  onClick={() => setSnapshotAttempt((current) => current + 1)}
                  className="shrink-0 rounded-lg bg-brand px-3 py-2 text-xs font-extrabold text-brand-contrast"
                >
                  Try again
                </button>
              </div>
            )}
          </div>

          <footer className="flex flex-col-reverse gap-2 border-t border-line bg-card p-3 sm:flex-row sm:p-4">
            <button
              type="button"
              onClick={closeSnapshotPreview}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border-2 border-line px-3 text-sm font-extrabold text-ink hover:bg-page"
            >
              <X size={15} aria-hidden />
              Cancel / Back
            </button>
            <button
              type="button"
              onClick={() => {
                if (!snapshotBlob) return;
                downloadSnapshot(snapshotBlob);
                toast("Poll snapshot downloaded.", "success");
              }}
              disabled={!snapshotBlob || !snapshotImageReady || snapshotBusy}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-violet-700 px-3 text-sm font-extrabold text-white hover:bg-violet-800 disabled:cursor-wait disabled:opacity-50"
            >
              <Download size={15} aria-hidden />
              Download
            </button>
            <button
              type="button"
              onClick={() => void shareSnapshot()}
              disabled={!snapshotBlob || !snapshotImageReady || snapshotBusy}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border-2 border-violet-200 bg-violet-50 px-3 text-sm font-extrabold text-violet-800 hover:bg-violet-100 disabled:cursor-wait disabled:opacity-50"
            >
              <Share2 size={15} aria-hidden />
              Share
            </button>
          </footer>
        </section>
      </div>
    )}
    </>
  );
}
