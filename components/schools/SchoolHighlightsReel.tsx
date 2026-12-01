"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent, type ReactNode } from "react";
import { motion } from "framer-motion";
import { ImagePlus, Loader2, MessageCircle, Send, X } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { SchoolBadge } from "@/components/ui/SchoolBadge";
import { VerifiedBadge } from "@/components/profile/VerifiedBadge";
import { useAuth } from "@/context/AuthContext";
import { useToast } from "@/components/ui/Toast";
import { describeError } from "@/lib/supabase";
import { useGistStore } from "@/store/gistStore";
import {
  createSchoolHighlight,
  addSchoolHighlightComment,
  fetchSchoolHighlightEngagement,
  fetchSchoolHighlights,
  setSchoolHighlightReaction,
  type SchoolHighlightComment,
  type SchoolHighlightEngagement,
  type SchoolHighlight,
} from "@/services/schoolHighlightsService";
import { useAuthGateStore } from "@/store/authGateStore";

const IMAGE_STORY_MS = 5_000;
const QUICK_REACTIONS = ["❤️", "🔥", "😂", "👏", "😮", "💯"];
const EMPTY_ENGAGEMENT: SchoolHighlightEngagement = { reactionCounts: {}, myReaction: null, comments: [] };

export function SchoolHighlightsReel({
  schoolId,
  schoolName,
  variant = "reel",
  children,
  className,
  promptOnOpen = false,
  onViewProfile,
  onAvatarClick,
  showAddButton = true,
  openRequest = 0,
}: {
  schoolId: string | null;
  schoolName?: string;
  variant?: "reel" | "avatar" | "story-bar";
  children?: ReactNode;
  className?: string;
  promptOnOpen?: boolean;
  onViewProfile?: () => void;
  onAvatarClick?: () => void;
  showAddButton?: boolean;
  openRequest?: number;
}) {
  const { user, profile } = useAuth();
  const { toast } = useToast();
  const openAuthGate = useAuthGateStore((state) => state.openAuthGate);
  const schools = useGistStore((state) => state.schools);
  const fileInput = useRef<HTMLInputElement>(null);
  const handledOpenRequest = useRef(0);
  const holdTimer = useRef<number | null>(null);
  const longPressRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const imageElapsedRef = useRef(0);
  const [highlights, setHighlights] = useState<SchoolHighlight[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [selectedHighlights, setSelectedHighlights] = useState<SchoolHighlight[]>([]);
  const [promptOpen, setPromptOpen] = useState(false);
  const [engagementState, setEngagementState] = useState<{
    highlightId: string | null;
    value: SchoolHighlightEngagement;
  }>({ highlightId: null, value: EMPTY_ENGAGEMENT });
  const [engagementLoadedFor, setEngagementLoadedFor] = useState<string | null>(null);
  const [engagementLoading, setEngagementLoading] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentFocused, setCommentFocused] = useState(false);
  const [isHolding, setIsHolding] = useState(false);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [reactionBusy, setReactionBusy] = useState(false);
  const [videoProgress, setVideoProgress] = useState({ storyId: "", percent: 0 });
  const [imageProgress, setImageProgress] = useState(0);
  const playbackPaused = isHolding || commentsOpen || commentFocused;

  const load = useCallback(async () => {
    try {
      setHighlights(await fetchSchoolHighlights(schoolId));
    } catch (error) {
      toast(describeError(error, "Highlights could not be loaded."), "danger");
    } finally {
      setLoading(false);
    }
  }, [schoolId, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const ownHighlight = highlights.some((highlight) => highlight.userId === user?.id);
  const shareSchoolId = schoolId ?? profile?.schoolId ?? null;
  const canShare = Boolean(!loading && shareSchoolId && user && profile?.schoolId === shareSchoolId && !ownHighlight);

  const moveStory = useCallback((step: number) => {
    setSelectedIndex((current) => {
      if (current === null) return null;
      const next = current + step;
      return next >= 0 && next < selectedHighlights.length ? next : null;
    });
  }, [selectedHighlights.length]);

  const openStories = (stories: SchoolHighlight[], index = 0) => {
    setSelectedHighlights(stories);
    setSelectedIndex(index);
  };

  useEffect(() => {
    if (!openRequest || loading || handledOpenRequest.current === openRequest) return;
    handledOpenRequest.current = openRequest;
    if (highlights.length > 0) {
      openStories(highlights);
    } else if (canShare) {
      fileInput.current?.click();
    } else {
      toast("You need to join this school before sharing a highlight.", "info");
    }
  }, [canShare, highlights, loading, openRequest, toast]);

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setUploading(true);
    try {
      if (!shareSchoolId) throw new Error("Choose your school before sharing a highlight.");
      await createSchoolHighlight(shareSchoolId, file);
      setEngagementState({ highlightId: null, value: EMPTY_ENGAGEMENT });
      setEngagementLoadedFor(null);
      setCommentsOpen(false);
      await load();
      toast("Your highlight is live for 24 hours.", "success");
    } catch (error) {
      toast(describeError(error, "Highlight could not be shared."), "danger");
    } finally {
      setUploading(false);
    }
  };

  const activeStory = selectedIndex === null ? null : selectedHighlights[selectedIndex] ?? null;
  const activeStoryIdRef = useRef<string | null>(null);
  activeStoryIdRef.current = activeStory?.id ?? null;
  const engagement = activeStory && engagementState.highlightId === activeStory.id
    ? engagementState.value
    : EMPTY_ENGAGEMENT;
  const engagementReady = Boolean(
    activeStory && engagementState.highlightId === activeStory.id &&
    engagementLoadedFor === activeStory.id && !engagementLoading,
  );
  const setEngagement = (
    update: SchoolHighlightEngagement | ((current: SchoolHighlightEngagement) => SchoolHighlightEngagement),
  ) => {
    const highlightId = activeStory?.id ?? null;
    setEngagementState((current) => ({
      highlightId,
      value: typeof update === "function"
        ? update(current.highlightId === highlightId ? current.value : EMPTY_ENGAGEMENT)
        : update,
    }));
  };

  useEffect(() => {
    setEngagement(EMPTY_ENGAGEMENT);
    setCommentsOpen(false);
    setCommentFocused(false);
    setCommentDraft("");
    setEngagementLoadedFor(null);
    if (!activeStory) {
      if (holdTimer.current !== null) {
        window.clearTimeout(holdTimer.current);
        holdTimer.current = null;
      }
      setIsHolding(false);
      setEngagementLoading(false);
      return;
    }

    let active = true;
    setEngagementLoading(true);
    void fetchSchoolHighlightEngagement(activeStory.id)
      .then((result) => {
        if (active && activeStoryIdRef.current === activeStory.id) {
          setEngagement(result);
          setEngagementLoadedFor(activeStory.id);
        }
      })
      .catch((error) => {
        if (active && activeStoryIdRef.current === activeStory.id) {
          toast(describeError(error, "Highlight reactions and comments could not be loaded."), "danger");
        }
      })
      .finally(() => {
        if (active && activeStoryIdRef.current === activeStory.id) setEngagementLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeStory?.id, toast]);

  const toggleReaction = async (emoji: string) => {
    if (!activeStory || !engagementReady || reactionBusy) return;
    if (!user) {
      openAuthGate({
        title: "React to this highlight",
        speech: "Create your Gist me student pass to react and comment on school highlights.",
        returnTo: window.location.pathname,
      });
      return;
    }

    const highlightId = activeStory.id;
    const previous = engagement;
    const nextReaction = engagement.myReaction === emoji ? null : emoji;
    const reactionCounts = { ...engagement.reactionCounts };
    if (engagement.myReaction) {
      reactionCounts[engagement.myReaction] = Math.max(0, (reactionCounts[engagement.myReaction] ?? 0) - 1);
      if (reactionCounts[engagement.myReaction] === 0) delete reactionCounts[engagement.myReaction];
    }
    if (nextReaction) reactionCounts[nextReaction] = (reactionCounts[nextReaction] ?? 0) + 1;
    setEngagement({ ...engagement, reactionCounts, myReaction: nextReaction });
    setReactionBusy(true);
    try {
      await setSchoolHighlightReaction(highlightId, nextReaction);
    } catch (error) {
      if (activeStoryIdRef.current === highlightId) setEngagement(previous);
      toast(describeError(error, "Your reaction could not be saved."), "danger");
    } finally {
      setReactionBusy(false);
    }
  };

  const sendComment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeStory || !commentDraft.trim() || commentBusy) return;
    if (!user) {
      openAuthGate({
        title: "Comment on this highlight",
        speech: "Create your Gist me student pass to react and comment on school highlights.",
        returnTo: window.location.pathname,
      });
      return;
    }

    const content = commentDraft.trim();
    const highlightId = activeStory.id;
    const temporaryId = `pending-${Date.now()}`;
    const optimisticComment: SchoolHighlightComment = {
      id: temporaryId,
      userId: user.id,
      content,
      createdAt: new Date().toISOString(),
      username: profile?.username ?? "You",
      avatarUrl: profile?.avatarUrl ?? null,
    };
    setEngagement((current) => ({ ...current, comments: [...current.comments, optimisticComment] }));
    setCommentDraft("");
    setCommentBusy(true);
    try {
      const savedComment = await addSchoolHighlightComment(highlightId, content, {
        username: profile?.username ?? "You",
        avatarUrl: profile?.avatarUrl ?? null,
      });
      if (activeStoryIdRef.current === highlightId) {
        setEngagement((current) => ({
          ...current,
          comments: current.comments.map((comment) => comment.id === temporaryId ? savedComment : comment),
        }));
      }
    } catch (error) {
      if (activeStoryIdRef.current === highlightId) {
        setEngagement((current) => ({
          ...current,
          comments: current.comments.filter((comment) => comment.id !== temporaryId),
        }));
        setCommentDraft(content);
      }
      toast(describeError(error, "Your comment could not be saved."), "danger");
    } finally {
      setCommentBusy(false);
    }
  };
  const openAvatar = () => {
    if (onAvatarClick) {
      onAvatarClick();
      return;
    }
    if (highlights.length > 0) {
      if (promptOnOpen) setPromptOpen(true);
      else openStories(highlights);
    } else if (canShare) {
      fileInput.current?.click();
    } else {
      onViewProfile?.();
    }
  };
  useEffect(() => {
    imageElapsedRef.current = 0;
    setImageProgress(0);
    setVideoProgress({ storyId: activeStory?.id ?? "", percent: 0 });
  }, [activeStory?.id]);

  useEffect(() => {
    if (!activeStory || activeStory.mediaType === "video" || playbackPaused) return;
    const startedAt = Date.now();
    const tick = () => {
      const elapsed = Math.min(IMAGE_STORY_MS, imageElapsedRef.current + Date.now() - startedAt);
      setImageProgress((elapsed / IMAGE_STORY_MS) * 100);
      if (elapsed >= IMAGE_STORY_MS) {
        imageElapsedRef.current = IMAGE_STORY_MS;
        moveStory(1);
      }
    };
    const interval = window.setInterval(tick, 50);
    return () => {
      window.clearInterval(interval);
      imageElapsedRef.current = Math.min(
        IMAGE_STORY_MS,
        imageElapsedRef.current + Date.now() - startedAt,
      );
    };
  }, [activeStory?.id, activeStory?.mediaType, moveStory, playbackPaused]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (playbackPaused) {
      video.pause();
      return;
    }
    void video.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("Could not resume highlight playback.", error);
    });
  }, [activeStory?.id, playbackPaused]);

  const startPress = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    longPressRef.current = false;
    videoRef.current?.pause();
    setIsHolding(true);
    holdTimer.current = window.setTimeout(() => {
      longPressRef.current = true;
      holdTimer.current = null;
    }, 180);
  };

  const endPress = () => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
    setIsHolding(false);
    if (longPressRef.current) {
      window.setTimeout(() => {
        longPressRef.current = false;
      }, 0);
    }
  };

  useEffect(() => {
    if (!activeStory) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedIndex(null);
      if (event.key === "ArrowRight") moveStory(1);
      if (event.key === "ArrowLeft") moveStory(-1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeStory, moveStory]);

  return (
    <>
      {variant === "story-bar" ? (
        <section aria-label="School highlights" className="relative min-w-0">
          <div className="flex items-center gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
            {(() => {
              const groups = new Map<string, SchoolHighlight[]>();
              for (const highlight of highlights) {
                const group = groups.get(highlight.schoolId) ?? [];
                group.push(highlight);
                groups.set(highlight.schoolId, group);
              }
              const primarySchool = schools.find((school) => school.id === profile?.schoolId);
              const primarySchoolId = profile?.schoolId ?? null;
              const primaryStories = profile?.schoolId ? groups.get(profile.schoolId) ?? [] : [];
              const otherGroups = [...groups.entries()].filter(([id]) => id !== profile?.schoolId);

              return (
                <>
                  {primarySchoolId && (primaryStories.length > 0 || canShare) && (
                    <div className="relative flex w-[72px] shrink-0 flex-col items-center gap-1">
                      <button
                        type="button"
                        onClick={() => primaryStories.length > 0 ? openStories(primaryStories) : canShare && fileInput.current?.click()}
                        disabled={primaryStories.length === 0 && !canShare}
                        aria-label={primaryStories.length ? `View ${primarySchool?.name ?? "school"} highlights` : `Add a highlight for ${primarySchool?.name ?? "your school"}`}
                        className={`flex size-[62px] items-center justify-center rounded-full p-[3px] disabled:opacity-70 ${primaryStories.length ? "bg-gradient-to-br from-[#8B5CF6] via-[#6D28D9] to-[#C4B5FD] shadow-[0_0_16px_rgba(139,92,246,0.45)]" : "border-2 border-dashed border-sky-400 bg-card"}`}
                      >
                        <span className="relative flex size-full items-center justify-center rounded-full border-2 border-card bg-card">
                          <SchoolBadge schoolId={primarySchoolId} crestUrl={primarySchool?.crestUrl} name={primarySchool?.name ?? "My school"} size="lg" />
                        </span>
                      </button>
                      {showAddButton && canShare && (
                        <button
                          type="button"
                          onClick={() => fileInput.current?.click()}
                          disabled={uploading}
                          aria-label="Add a school highlight"
                          className="absolute right-0 top-9 flex size-7 items-center justify-center rounded-full border-2 border-card bg-sky-500 text-white shadow-lg"
                        >
                          {uploading ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <ImagePlus size={14} aria-hidden />}
                        </button>
                      )}
                      <span className="max-w-full truncate text-center text-[10px] font-bold text-ink">
                        {primarySchool?.shortName ?? "My school"}
                      </span>
                    </div>
                  )}
                  {otherGroups.map(([groupSchoolId, stories]) => {
                    const school = schools.find((item) => item.id === groupSchoolId);
                    const name = school?.name ?? stories[0]?.author.username ?? "School";
                    return (
                      <button
                        key={groupSchoolId}
                        type="button"
                        onClick={() => openStories(stories)}
                        aria-label={`View ${name} highlights`}
                        className="flex w-[72px] shrink-0 flex-col items-center gap-1"
                      >
                        <span className="flex size-[62px] items-center justify-center rounded-full bg-gradient-to-br from-[#8B5CF6] via-[#6D28D9] to-[#C4B5FD] p-[3px] shadow-[0_0_16px_rgba(139,92,246,0.45)]">
                          <span className="flex size-full items-center justify-center rounded-full border-2 border-card bg-card">
                            <SchoolBadge schoolId={groupSchoolId} crestUrl={school?.crestUrl} name={name} size="lg" />
                          </span>
                        </span>
                        <span className="max-w-full truncate text-center text-[10px] font-bold text-ink">
                          {school?.shortName ?? name}
                        </span>
                      </button>
                    );
                  })}
                  {!loading && groups.size === 0 && !primarySchoolId && (
                    <p className="py-2 text-xs font-semibold text-ink-muted">School highlights will appear here.</p>
                  )}
                  {loading && <Loader2 size={16} className="m-5 animate-spin text-brand-deep" aria-label="Loading highlights" />}
                </>
              );
            })()}
          </div>
          {canShare && <p className="mt-1 text-[10px] font-semibold text-ink-muted">Share one photo or short video. It stays for 24 hours.</p>}
        </section>
      ) : variant === "avatar" ? (
        <div className={`relative inline-flex shrink-0 ${className ?? ""}`}>
          <button
            type="button"
            onClick={openAvatar}
            aria-label={highlights.length ? `Open ${schoolName ?? "school"} highlights` : canShare ? "Add a school highlight" : `View ${schoolName ?? "school"} profile`}
            className="size-full rounded-full focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-soft"
          >
            <span className={`flex rounded-full p-[3px] transition-shadow ${highlights.length ? "bg-gradient-to-br from-[#8B5CF6] via-[#6D28D9] to-[#C4B5FD] shadow-[0_0_18px_rgba(139,92,246,0.55)]" : "bg-transparent"}`}>
              <span className="flex rounded-full bg-card p-[2px]">{children}</span>
            </span>
          </button>
          {showAddButton && canShare && (
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={uploading}
              aria-label="Add a highlight"
              className="absolute -bottom-1 -right-1 z-10 flex size-8 items-center justify-center rounded-full border-2 border-card bg-sky-500 text-white shadow-lg"
            >
              {uploading ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <ImagePlus size={15} aria-hidden />}
            </button>
          )}
        </div>
      ) : (
      <section aria-label={`${schoolName ?? "School"} highlights`} className="my-4 rounded-2xl border-2 border-line bg-card px-3 py-3 shadow-[0_3px_0_var(--border-color)]">
        <div className="flex items-start gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
          {canShare && (
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={uploading}
              className="flex w-[74px] shrink-0 flex-col items-center gap-1.5 text-center"
            >
              <span className="relative flex size-[62px] items-center justify-center rounded-full border-2 border-dashed border-sky-400 bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300">
                {uploading ? <Loader2 size={21} className="animate-spin" aria-hidden /> : <ImagePlus size={21} aria-hidden />}
                {!uploading && <span className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full border-2 border-card bg-sky-500 text-white">+</span>}
              </span>
              <span className="max-w-full truncate text-[10px] font-bold text-ink-muted">{uploading ? "Sharing…" : "Add highlight"}</span>
            </button>
          )}
          {highlights.map((highlight, index) => (
            <button
              key={highlight.id}
              type="button"
              onClick={() => openStories(highlights, index)}
              className="flex w-[74px] shrink-0 flex-col items-center gap-1.5 text-center"
              aria-label={`View ${highlight.author.username}'s highlight`}
            >
              <span className="flex size-[62px] items-center justify-center rounded-full bg-gradient-to-br from-[#8B5CF6] via-[#6D28D9] to-[#C4B5FD] p-[3px] shadow-[0_0_14px_rgba(139,92,246,0.4)]">
                <span className="flex size-full items-center justify-center rounded-full border-2 border-card bg-card">
                  <Avatar name={highlight.author.username} src={highlight.author.avatarUrl} userId={highlight.author.id} size="md" />
                </span>
              </span>
              <span className="flex max-w-full items-center gap-0.5 truncate text-[10px] font-bold text-ink">
                <span className="truncate">{highlight.author.username}</span>
                <VerifiedBadge
                  isVerified={highlight.author.isVerified}
                  verifiedExpiresAt={highlight.author.verifiedExpiresAt}
                  verifiedTitle={highlight.author.verifiedTitle}
                  isAdmin={highlight.author.isAdmin}
                  role={highlight.author.role}
                />
              </span>
            </button>
          ))}
          {!loading && !canShare && highlights.length === 0 && (
            <p className="py-2 text-xs font-semibold text-ink-muted">No highlights yet.</p>
          )}
          {loading && <Loader2 size={16} className="m-5 animate-spin text-brand-deep" aria-label="Loading highlights" />}
        </div>
        {canShare && <p className="mt-1 text-[10px] font-semibold text-ink-muted">One photo or short video. It stays for 24 hours.</p>}
      </section>
      )}

      <input
        ref={fileInput}
        type="file"
        accept="image/*,video/mp4,video/webm,video/quicktime,video/ogg"
        onChange={(event) => void upload(event)}
        className="sr-only"
        aria-label="Choose a photo or short video"
      />

      {promptOpen && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/65 p-4" role="dialog" aria-modal="true" aria-labelledby="highlight-choice-title">
          <div className="w-full max-w-xs rounded-2xl border border-line bg-card p-4 shadow-2xl">
            <div className="flex items-center justify-between gap-3">
              <h2 id="highlight-choice-title" className="text-sm font-extrabold text-ink">{schoolName ?? "School"}</h2>
              <button type="button" onClick={() => setPromptOpen(false)} aria-label="Close choices" className="flex size-9 items-center justify-center rounded-xl text-ink-muted hover:bg-page">
                <X size={17} aria-hidden />
              </button>
            </div>
            <div className="mt-3 grid gap-2">
              <button
                type="button"
                onClick={() => {
                  setPromptOpen(false);
                  onViewProfile?.();
                }}
                className="min-h-11 rounded-xl border-2 border-line bg-page px-3 text-left text-sm font-bold text-ink hover:border-brand"
              >
                View Profile
              </button>
              <button
                type="button"
                onClick={() => {
                  setPromptOpen(false);
                  openStories(highlights);
                }}
                className="min-h-11 rounded-xl bg-brand-deep px-3 text-left text-sm font-bold text-brand-contrast hover:brightness-110"
              >
                View the Highlight
              </button>
            </div>
          </div>
        </div>
      )}
      {activeStory && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/95 p-3 text-white" role="dialog" aria-modal="true" aria-label={`${activeStory.author.username}'s highlight`}>
          <div
            className="relative flex h-[min(90dvh,780px)] w-full max-w-[430px] flex-col overflow-hidden rounded-3xl bg-neutral-950"
            onPointerDown={startPress}
            onPointerUp={endPress}
            onPointerCancel={endPress}
            onPointerLeave={endPress}
          >
            <div className="absolute inset-x-0 top-0 z-20 p-3">
              <div className="mb-3 flex gap-1" aria-hidden="true">
                {selectedHighlights.map((highlight, index) => (
                  <span key={highlight.id} className="h-0.5 flex-1 overflow-hidden rounded-full bg-white/35">
                    <motion.span
                      key={`${highlight.id}-${activeStory.id}`}
                      initial={{ width: index < selectedIndex! ? "100%" : "0%" }}
                      animate={{
                        width: index < selectedIndex!
                          ? "100%"
                          : index === selectedIndex
                            ? activeStory.mediaType === "video"
                              ? `${videoProgress.storyId === activeStory.id ? videoProgress.percent : 0}%`
                              : `${imageProgress}%`
                            : "0%",
                      }}
                      transition={{
                        duration: index === selectedIndex && activeStory.mediaType === "image" ? 0.05 : 0.18,
                        ease: "linear",
                      }}
                      className="block h-full bg-white"
                    />
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Avatar name={activeStory.author.username} src={activeStory.author.avatarUrl} userId={activeStory.author.id} size="sm" />
                <span className="text-sm font-extrabold">{activeStory.author.username}</span>
                <VerifiedBadge
                  isVerified={activeStory.author.isVerified}
                  verifiedExpiresAt={activeStory.author.verifiedExpiresAt}
                  verifiedTitle={activeStory.author.verifiedTitle}
                  isAdmin={activeStory.author.isAdmin}
                  role={activeStory.author.role}
                />
                <button type="button" onClick={() => setSelectedIndex(null)} className="ml-auto flex size-10 items-center justify-center rounded-full bg-black/35" aria-label="Close highlight">
                  <X size={20} aria-hidden />
                </button>
              </div>
            </div>
            {activeStory.mediaType === "video" ? (
              <video
                ref={videoRef}
                key={activeStory.id}
                src={activeStory.mediaUrl}
                poster={activeStory.thumbnailUrl ?? undefined}
                autoPlay
                playsInline
                onEnded={() => moveStory(1)}
                onError={() => moveStory(1)}
                onTimeUpdate={(event) => {
                  const duration = event.currentTarget.duration;
                  if (Number.isFinite(duration) && duration > 0) {
                    setVideoProgress({
                      storyId: activeStory.id,
                      percent: Math.min(100, (event.currentTarget.currentTime / duration) * 100),
                    });
                  }
                }}
                className="h-full w-full object-contain"
              />
            ) : (
              <img src={activeStory.mediaUrl} alt={`${activeStory.author.username}'s school highlight`} className="h-full w-full object-contain" />
            )}
            <button
              type="button"
              onClick={(event) => {
                if (longPressRef.current) {
                  longPressRef.current = false;
                  event.preventDefault();
                  return;
                }
                moveStory(-1);
              }}
              aria-label="Previous highlight"
              className="absolute bottom-28 left-0 top-16 z-10 w-1/3"
            />
            <button
              type="button"
              onClick={(event) => {
                if (longPressRef.current) {
                  longPressRef.current = false;
                  event.preventDefault();
                  return;
                }
                moveStory(1);
              }}
              aria-label="Next highlight"
              className="absolute bottom-28 right-0 top-16 z-10 w-2/3"
            />
            <div className="absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black via-black/90 to-transparent px-3 pb-4 pt-12" style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}>
              <div className="flex items-center gap-1.5">
                {QUICK_REACTIONS.map((emoji) => {
                  const count = engagement.reactionCounts[emoji] ?? 0;
                  const selected = engagement.myReaction === emoji;
                  return (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => void toggleReaction(emoji)}
                      disabled={reactionBusy || !engagementReady}
                      aria-label={`${selected ? "Remove" : "Send"} ${emoji} reaction${count ? `, ${count} total` : ""}`}
                      aria-pressed={selected}
                      className={`flex min-h-9 min-w-9 items-center justify-center gap-0.5 rounded-full px-1.5 text-sm transition-colors disabled:opacity-60 ${selected ? "bg-white/25 ring-1 ring-white/70" : "bg-black/30 hover:bg-white/15"}`}
                    >
                      <span>{emoji}</span>
                      {count > 0 && <span className="text-[9px] font-bold">{count}</span>}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setCommentsOpen((open) => !open)}
                  aria-expanded={commentsOpen}
                  className="ml-auto inline-flex min-h-9 items-center gap-1.5 rounded-full bg-black/30 px-3 text-xs font-bold hover:bg-white/15"
                >
                  <MessageCircle size={15} aria-hidden />
                  {engagement.comments.length}
                </button>
              </div>
              {commentsOpen && (
                <div className="mt-2 max-h-[34dvh] space-y-2 overflow-y-auto rounded-2xl bg-black/65 p-3" aria-label="Highlight comments">
                  {engagementLoading ? (
                    <p className="text-xs font-semibold text-white/70">Loading comments…</p>
                  ) : engagement.comments.length === 0 ? (
                    <p className="text-xs font-semibold text-white/70">No comments yet. Start the conversation.</p>
                  ) : engagement.comments.map((comment) => (
                    <div key={comment.id} className="flex items-start gap-2">
                      <Avatar name={comment.username} src={comment.avatarUrl} userId={comment.userId} size="sm" className="size-7" />
                      <p className="min-w-0 flex-1 text-xs leading-relaxed">
                        <span className="mr-1 font-extrabold">{comment.username}</span>
                        <span className="whitespace-pre-wrap break-words text-white/90">{comment.content}</span>
                      </p>
                    </div>
                  ))}
                </div>
              )}
              <form onSubmit={(event) => void sendComment(event)} className="mt-2 flex items-center gap-2">
                <input
                  value={commentDraft}
                  onChange={(event) => setCommentDraft(event.target.value.slice(0, 280))}
                  onFocus={() => setCommentFocused(true)}
                  onBlur={() => setCommentFocused(false)}
                  maxLength={280}
                  placeholder="Add a comment…"
                  aria-label="Add a highlight comment"
                  className="min-h-10 min-w-0 flex-1 rounded-full border border-white/25 bg-black/35 px-4 text-xs text-white outline-none placeholder:text-white/60 focus:border-white/70"
                />
                <button
                  type="submit"
                  disabled={!commentDraft.trim() || commentBusy}
                  aria-label="Send comment"
                  className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand text-white disabled:opacity-50"
                >
                  {commentBusy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Send size={15} aria-hidden />}
                </button>
              </form>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
