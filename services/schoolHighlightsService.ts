import { COMPRESSION_PRESETS, compressImageFile } from "@/lib/imageCompression";
import { currentUserId, requireUserId, supabase } from "@/lib/supabase";
import { isVideoFile } from "@/services/storageService";
import { uploadFileToR2WithMetadata } from "@/lib/r2Upload";

interface SchoolHighlightAuthor {
  id: string;
  username: string;
  avatar_url: string | null;
  is_verified: boolean | null;
  verified_expires_at: string | null;
  verified_title: string | null;
  is_admin: boolean | null;
  role: string | null;
}

interface SchoolHighlightRow {
  id: string;
  user_id: string;
  school_id: string;
  media_url: string;
  thumbnail_url: string | null;
  media_type: "image" | "video";
  created_at: string;
  expires_at: string;
  author: SchoolHighlightAuthor | SchoolHighlightAuthor[] | null;
}

export interface SchoolHighlight {
  id: string;
  userId: string;
  schoolId: string;
  mediaUrl: string;
  thumbnailUrl: string | null;
  mediaType: "image" | "video";
  createdAt: string;
  expiresAt: string;
  author: {
    id: string;
    username: string;
    avatarUrl: string | null;
    isVerified: boolean;
    verifiedExpiresAt: string | null;
    verifiedTitle: string | null;
    isAdmin: boolean;
    role: string | null;
  };
}

export interface SchoolHighlightComment {
  id: string;
  userId: string;
  content: string;
  createdAt: string;
  username: string;
  avatarUrl: string | null;
}

export interface SchoolHighlightEngagement {
  reactionCounts: Record<string, number>;
  myReaction: string | null;
  comments: SchoolHighlightComment[];
}

interface HighlightReactionRow {
  user_id: string;
  emoji: string;
}

interface HighlightCommentRow {
  id: string;
  user_id: string;
  content: string;
  created_at: string;
  author: {
    username: string;
    avatar_url: string | null;
  } | Array<{
    username: string;
    avatar_url: string | null;
  }> | null;
}

interface HighlightCommentInsertRow {
  id: string;
  user_id: string;
  content: string;
  created_at: string;
}

function highlightInteractionError(error: { code?: string; message: string }): Error {
  if (error.code === "42P01" || error.code === "PGRST205") {
    return new Error("Highlight reactions and comments need the school_highlight_interactions.sql migration.");
  }
  return new Error(error.message);
}

export async function fetchSchoolHighlightEngagement(highlightId: string): Promise<SchoolHighlightEngagement> {
  const [viewerId, reactionsResult, commentsResult] = await Promise.all([
    currentUserId(),
    supabase
      .from("school_highlight_reactions")
      .select("user_id, emoji")
      .eq("highlight_id", highlightId)
      .returns<HighlightReactionRow[]>(),
    supabase
      .from("school_highlight_comments")
      .select("id, user_id, content, created_at, author:profiles(username, avatar_url)")
      .eq("highlight_id", highlightId)
      .order("created_at", { ascending: true })
      .returns<HighlightCommentRow[]>(),
  ]);
  if (reactionsResult.error) throw highlightInteractionError(reactionsResult.error);
  if (commentsResult.error) throw highlightInteractionError(commentsResult.error);

  const reactionCounts: Record<string, number> = {};
  let myReaction: string | null = null;
  for (const reaction of reactionsResult.data ?? []) {
    reactionCounts[reaction.emoji] = (reactionCounts[reaction.emoji] ?? 0) + 1;
    if (reaction.user_id === viewerId) myReaction = reaction.emoji;
  }

  return {
    reactionCounts,
    myReaction,
    comments: (commentsResult.data ?? []).flatMap((comment) => {
      const author = Array.isArray(comment.author) ? comment.author[0] ?? null : comment.author;
      return author ? [{
        id: comment.id,
        userId: comment.user_id,
        content: comment.content,
        createdAt: comment.created_at,
        username: author.username,
        avatarUrl: author.avatar_url,
      }] : [];
    }),
  };
}

export async function setSchoolHighlightReaction(highlightId: string, emoji: string | null): Promise<void> {
  const userId = await requireUserId();
  const request = emoji
    ? supabase
        .from("school_highlight_reactions")
        .upsert({ highlight_id: highlightId, user_id: userId, emoji }, { onConflict: "highlight_id,user_id" })
    : supabase
        .from("school_highlight_reactions")
        .delete()
        .eq("highlight_id", highlightId)
        .eq("user_id", userId);
  const { error } = await request;
  if (error) throw highlightInteractionError(error);
}

export async function addSchoolHighlightComment(
  highlightId: string,
  content: string,
  author: { username: string; avatarUrl: string | null }
): Promise<SchoolHighlightComment> {
  const userId = await requireUserId();
  const trimmedContent = content.trim();
  if (!trimmedContent || trimmedContent.length > 280) {
    throw new Error("Comments must be between 1 and 280 characters.");
  }

  const { data, error } = await supabase
    .from("school_highlight_comments")
    .insert({ highlight_id: highlightId, user_id: userId, content: trimmedContent })
    .select("id, user_id, content, created_at")
    .single<HighlightCommentInsertRow>();
  if (error) throw highlightInteractionError(error);
  return {
    id: data.id,
    userId: data.user_id,
    content: data.content,
    createdAt: data.created_at,
    username: author.username,
    avatarUrl: author.avatarUrl,
  };
}

export async function fetchSchoolHighlights(schoolId: string | null): Promise<SchoolHighlight[]> {
  let query = supabase
    .from("school_highlights")
    .select("id, user_id, school_id, media_url, thumbnail_url, media_type, created_at, expires_at, author:profiles(id, username, avatar_url, is_verified, verified_expires_at, verified_title, is_admin, role)")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: true })
    .limit(100);
  if (schoolId) query = query.eq("school_id", schoolId);
  const { data, error } = await query.returns<SchoolHighlightRow[]>();
  if (error) throw new Error(error.message);

  return (data ?? []).flatMap((row) => {
    const author = Array.isArray(row.author) ? row.author[0] : row.author;
    if (!author) return [];
    return [{
      id: row.id,
      userId: row.user_id,
      schoolId: row.school_id,
      mediaUrl: row.media_url,
      thumbnailUrl: row.thumbnail_url,
      mediaType: row.media_type,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      author: {
        id: author.id,
        username: author.username,
        avatarUrl: author.avatar_url,
        isVerified: author.is_verified === true,
        verifiedExpiresAt: author.verified_expires_at,
        verifiedTitle: author.verified_title,
        isAdmin: author.is_admin === true,
        role: author.role,
      },
    }];
  });
}

export async function createSchoolHighlight(schoolId: string, file: File): Promise<void> {
  const video = isVideoFile(file);
  if (!video && !file.type.startsWith("image/")) {
    throw new Error("Choose a photo or a video.");
  }
  if (video && file.size > 30 * 1024 * 1024) {
    throw new Error("Highlight videos must be 30MB or smaller.");
  }

  const mediaFile = video ? file : await compressImageFile(file, COMPRESSION_PRESETS.posts);
  const contentType = video ? file.type.split(";")[0] : mediaFile.type;
  const uploaded = await uploadFileToR2WithMetadata(mediaFile, "highlights", contentType, schoolId);
  if (video && (uploaded.duration === undefined || uploaded.duration > 15)) {
    throw new Error("Highlight videos must be 15 seconds or shorter.");
  }

  const { error } = await supabase.rpc("create_school_highlight", {
    p_school_id: schoolId,
    p_media_url: uploaded.url,
    p_thumbnail_url: uploaded.thumbnailUrl ?? null,
    p_media_type: video ? "video" : "image",
  });
  if (error) throw new Error(error.message);
}
