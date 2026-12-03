import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { deleteFromR2 } from "@/lib/r2";
import { CLOUDFLARE_MEDIA_ORIGIN } from "@/lib/mediaUrl";
import {
  CommunitySafetyViolationError,
  moderatePostCaption,
  ModerationUnavailableError,
} from "@/lib/moderation";
import { isUserGlobalAdmin } from "@/lib/adminAccess";

export const runtime = "nodejs";

interface SubmittedMedia {
  url: string;
  mediaType: "image" | "video";
  duration: number | null;
  thumbnailUrl: string | null;
}

interface SubmittedPoll {
  question: string;
  options: string[];
}

class PostRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "PostRequestError";
  }
}

function parsePoll(value: unknown): SubmittedPoll | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value !== "object" ||
    !("question" in value) ||
    typeof value.question !== "string" ||
    !("options" in value) ||
    !Array.isArray(value.options)
  ) {
    throw new PostRequestError("Your poll details are invalid.", 400);
  }
  const question = value.question.trim();
  const options = value.options.map((option) =>
    typeof option === "string" ? option.trim() : ""
  );
  if (
    question.length < 1 ||
    question.length > 160 ||
    options.length < 2 ||
    options.length > 6 ||
    options.some((option) => option.length < 1 || option.length > 80)
  ) {
    throw new PostRequestError("Add a poll question and 2–6 options (each up to 80 characters).", 400);
  }
  return { question, options };
}

function errorResponse(message: string, status: number, requestId: string): Response {
  return Response.json(
    { error: message, requestId },
    { status, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } },
  );
}

function readMediaKey(value: unknown, userId: string): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.origin !== CLOUDFLARE_MEDIA_ORIGIN || url.search || url.hash) return null;
    const key = url.pathname.slice(1).split("/").map(decodeURIComponent).join("/");
    const parts = key.split("/");
    if (
      parts.length < 5 ||
      parts[0] !== "posts" ||
      !/^\d+-[0-9a-f-]{36}$/i.test(parts[1] ?? "") ||
      parts[2] !== userId ||
      parts[3] !== "posts" ||
      parts.some((part) => !part || part === "." || part === "..")
    ) {
      return null;
    }
    return key;
  } catch {
    return null;
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function columnExists(
  client: SupabaseClient,
  table: "posts" | "post_media",
  column: string
): Promise<boolean> {
  const { error } = await client.from(table).select(column).limit(1);
  if (error && (error.code === "42703" || error.code === "PGRST204")) return false;
  if (error && (error.code === "42P01" || error.code === "PGRST205")) return false;
  if (error) throw new Error(error.message);
  return true;
}

async function removeStagedMedia(keys: string[]): Promise<void> {
  const results = await Promise.allSettled(keys.map((key) => deleteFromR2(key)));
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("Could not remove staged media after a rejected gist.", result.reason);
    }
  }
}

export async function POST(request: Request): Promise<Response> {
  const suppliedRequestId = request.headers.get("x-request-id");
  const requestId = suppliedRequestId && /^[a-zA-Z0-9-]{8,80}$/.test(suppliedRequestId)
    ? suppliedRequestId
    : crypto.randomUUID();
  let phase = "authenticate";
  let authenticatedUserId: string | null = null;
  const accessToken = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return errorResponse("Please sign in to continue.", 401, requestId);

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Supabase server-side post creation is not configured.");
    return errorResponse("Post publishing is not available right now.", 500, requestId);
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(accessToken);
  if (authError || !authData.user) return errorResponse("Please sign in to continue.", 401, requestId);

  const user = authData.user;
  authenticatedUserId = user.id;
  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let mediaKeys: string[] = [];
  let createdPostId: string | null = null;
  try {
    phase = "validate_request";
    const body: unknown = await request.json();
    if (
      typeof body !== "object" ||
      body === null ||
      !("content" in body) ||
      typeof body.content !== "string" ||
      body.content.trim().length > 300 ||
      !("schoolId" in body) ||
      (body.schoolId !== null && !isUuid(body.schoolId)) ||
      !("groupId" in body) ||
      (body.groupId !== null && !isUuid(body.groupId)) ||
      ("campusAnnouncement" in body && typeof body.campusAnnouncement !== "boolean") ||
      !("media" in body) ||
      !Array.isArray(body.media) ||
      body.media.length > 8
    ) {
      return errorResponse("Your gist details are invalid.", 400, requestId);
    }

    const content = body.content.trim();
    const campusAnnouncement = "campusAnnouncement" in body && body.campusAnnouncement === true;
    const submittedAnnouncementSchoolId = "campusAnnouncementSchoolId" in body
      ? body.campusAnnouncementSchoolId
      : null;
    const poll = parsePoll("poll" in body ? body.poll : null);
    const media: SubmittedMedia[] = [];
    for (const item of body.media) {
      if (
        typeof item !== "object" ||
        item === null ||
        !("url" in item) ||
        !("mediaType" in item) ||
        (item.mediaType !== "image" && item.mediaType !== "video") ||
        !("duration" in item) ||
        (item.duration !== null &&
          (typeof item.duration !== "number" || !Number.isFinite(item.duration))) ||
        ("thumbnailUrl" in item && item.thumbnailUrl !== null && typeof item.thumbnailUrl !== "string")
      ) {
        throw new PostRequestError("One of the uploaded files is invalid.", 400);
      }
      const key = readMediaKey(item.url, user.id);
      if (!key) throw new PostRequestError("One of the uploaded files is not yours.", 403);
      mediaKeys.push(key);
      const thumbnailKey = readMediaKey("thumbnailUrl" in item ? item.thumbnailUrl : null, user.id);
      if (item.mediaType === "video" && item.thumbnailUrl && !thumbnailKey) {
        throw new PostRequestError("One of the video thumbnails is not yours.", 403);
      }
      if (thumbnailKey) mediaKeys.push(thumbnailKey);
      media.push({
        url: item.url as string,
        mediaType: item.mediaType,
        duration: item.duration as number | null,
        thumbnailUrl: thumbnailKey ? item.thumbnailUrl as string : null,
      });
    }

    if (!content && media.length === 0 && !poll) {
      throw new PostRequestError("Please add text, media, or a poll to publish.", 400);
    }
    const imageCount = media.filter((item) => item.mediaType === "image").length;
    const videoCount = media.length - imageCount;
    if (imageCount > 5 || videoCount > 3) {
      throw new PostRequestError("A gist can include up to 5 images and 3 videos.", 400);
    }

    phase = "moderate_content";
    await moderatePostCaption(content, user.id);
    if (poll) await moderatePostCaption(`${poll.question}\n${poll.options.join("\n")}`, user.id);

    let globalAdmin = isUserGlobalAdmin(user.email);
    if (!globalAdmin) {
      const { data, error } = await authClient.rpc("is_global_admin", {});
      if (error) throw new Error("Could not verify admin permissions.");
      globalAdmin = data === true;
    }
    if (!body.schoolId && !globalAdmin) {
      throw new PostRequestError("Choose your school in your profile before publishing a gist.", 400);
    }

    let campusAnnouncementSchoolId: string | null = null;
    if (campusAnnouncement) {
      if (!isUuid(submittedAnnouncementSchoolId)) {
        throw new PostRequestError("Choose the school for this campus announcement.", 400);
      }
      if (!content) {
        throw new PostRequestError("Add a short text summary for the campus SMS alert.", 400);
      }
      const { data: announcementSchool, error: announcementSchoolError } = await serviceClient
        .from("schools")
        .select("id")
        .eq("id", submittedAnnouncementSchoolId)
        .maybeSingle<{ id: string }>();
      if (announcementSchoolError) throw new Error("Could not verify the selected announcement school.");
      if (!announcementSchool) {
        throw new PostRequestError("Choose a school for the campus alert.", 400);
      }
      const { data: authorProfile, error: authorProfileError } = await serviceClient
        .from("profiles")
        .select("is_admin, role")
        .eq("id", user.id)
        .maybeSingle<{ is_admin: boolean | null; role: string | null }>();
      if (authorProfileError) throw new Error("Could not verify announcement permissions.");
      let canAnnounce = globalAdmin || authorProfile?.is_admin === true || authorProfile?.role === "global_admin";
      if (!canAnnounce) {
        const { data: schoolRole, error: schoolRoleError } = await serviceClient
          .from("admin_roles")
          .select("id")
          .eq("user_id", user.id)
          .eq("role", "school_moderator")
          .eq("school_id", submittedAnnouncementSchoolId)
          .maybeSingle<{ id: string }>();
        if (schoolRoleError) throw new Error("Could not verify announcement permissions.");
        canAnnounce = Boolean(schoolRole);
      }
      if (!canAnnounce) {
        throw new PostRequestError("Only a school moderator or global admin can send a campus alert.", 403);
      }
      campusAnnouncementSchoolId = submittedAnnouncementSchoolId;
    }

    phase = "check_database_capabilities";
    const [groupsAvailable, postMediaAvailable, mediaTypeAvailable, durationAvailable, thumbnailAvailable] =
      await Promise.all([
        columnExists(serviceClient, "posts", "group_id"),
        serviceClient.from("post_media").select("id").limit(1).then(({ error }) => {
          if (error && (error.code === "42P01" || error.code === "PGRST205")) return false;
          if (error) throw new Error(error.message);
          return true;
        }),
        columnExists(serviceClient, "posts", "media_type"),
        columnExists(serviceClient, "posts", "video_duration_seconds"),
        columnExists(serviceClient, "posts", "video_thumbnail_url"),
      ]);

    if (media.length > 1 && !postMediaAvailable) {
      throw new PostRequestError("Multiple attachments need the post media database migration.", 400);
    }
    if (poll) {
      const [{ error: pollsError }, hasPollColumn] = await Promise.all([
        serviceClient.from("polls").select("id").limit(1),
        columnExists(serviceClient, "posts", "has_poll"),
      ]);
      if (pollsError) {
        if (pollsError.code === "42P01" || pollsError.code === "PGRST205") {
          throw new PostRequestError("Polls need the post polls database migration.", 400);
        }
        throw new Error(pollsError.message);
      }
      if (!hasPollColumn) {
        throw new PostRequestError("Polls need the post polls database migration.", 400);
      }
    }

    let groupId: string | null = null;
    if (body.groupId && groupsAvailable) {
      const { data, error } = await serviceClient
        .from("school_groups")
        .select("id")
        .eq("id", body.groupId)
        .eq("school_id", body.schoolId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) throw new PostRequestError("Choose a group from your school.", 400);
      groupId = body.groupId;
    }

    const firstMedia = media[0] ?? null;
    const post: Record<string, unknown> = {
      user_id: user.id,
      school_id: body.schoolId,
      content,
      media_url: firstMedia?.url ?? null,
      ...(poll ? { has_poll: true } : {}),
      is_campus_announcement: campusAnnouncement,
      campus_announcement_school_id: campusAnnouncementSchoolId,
      post_type: "public",
      status: "active",
      ...(groupsAvailable && groupId ? { group_id: groupId } : {}),
    };
    if (firstMedia && mediaTypeAvailable) {
      post.media_type = firstMedia.mediaType;
      if (firstMedia.mediaType === "video" && durationAvailable) {
        post.video_duration_seconds =
          firstMedia.duration === null ? null : Math.max(0, Math.round(firstMedia.duration));
      }
      if (firstMedia.mediaType === "video" && thumbnailAvailable) {
        post.video_thumbnail_url = firstMedia.thumbnailUrl;
      }
    }

    phase = "insert_post";
    const { data: created, error: createError } = await serviceClient
      .from("posts")
      .insert(post)
      .select("id")
      .single<{ id: string }>();
    if (createError) throw new Error(createError.message);
    createdPostId = created.id;

    if (media.length > 0 && postMediaAvailable) {
      phase = "persist_post_media";
      const [postMediaTypeAvailable, postMediaDurationAvailable, postMediaThumbnailAvailable] = await Promise.all([
        columnExists(serviceClient, "post_media", "media_type"),
        columnExists(serviceClient, "post_media", "video_duration_seconds"),
        columnExists(serviceClient, "post_media", "video_thumbnail_url"),
      ]);
      const rows = media.map((item, index) => ({
        post_id: created.id,
        media_url: item.url,
        ...(postMediaTypeAvailable ? { media_type: item.mediaType } : {}),
        ...(postMediaDurationAvailable
          ? {
              video_duration_seconds:
                item.mediaType === "video" && item.duration !== null
                  ? Math.max(0, Math.round(item.duration))
                  : null,
            }
          : {}),
        ...(postMediaThumbnailAvailable
          ? { video_thumbnail_url: item.mediaType === "video" ? item.thumbnailUrl : null }
          : {}),
        sort_order: index,
      }));
      const { data: persistedMedia, error: mediaError } = await serviceClient
        .from("post_media")
        .insert(rows)
        .select("post_id, media_url")
        .returns<Array<{ post_id: string; media_url: string }>>();
      if (mediaError) throw new Error(mediaError.message);
      const persistedUrls = new Set((persistedMedia ?? []).map((item) => item.media_url));
      if (media.some((item) => !persistedUrls.has(item.url))) {
        throw new Error("Not all uploaded media could be saved with the gist.");
      }
    }

    if (poll) {
      phase = "persist_poll";
      const { data: createdPoll, error: pollCreateError } = await serviceClient
        .from("polls")
        .insert({ post_id: created.id, question: poll.question })
        .select("id")
        .single<{ id: string }>();
      if (pollCreateError) throw new Error(pollCreateError.message);
      const { error: optionsError } = await serviceClient.from("poll_options").insert(
        poll.options.map((option, sortOrder) => ({
          poll_id: createdPoll.id,
          text: option,
          sort_order: sortOrder,
        }))
      );
      if (optionsError) throw new Error(optionsError.message);
    }

    return Response.json(
      { id: created.id, requestId },
      { headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } },
    );
  } catch (error) {
    if (mediaKeys.length > 0) await removeStagedMedia(mediaKeys);
    if (createdPostId) {
      const { error: rollbackError } = await serviceClient.from("posts").delete().eq("id", createdPostId);
      if (rollbackError) console.error("Could not remove a partially-created gist.", rollbackError);
    }
    if (error instanceof PostRequestError) {
      console.warn("Gist creation was rejected.", {
        requestId,
        phase,
        userId: authenticatedUserId,
        status: error.status,
      });
      return errorResponse(error.message, error.status, requestId);
    }
    if (error instanceof CommunitySafetyViolationError) {
      return errorResponse(error.message, 422, requestId);
    }
    if (error instanceof ModerationUnavailableError) {
      return errorResponse(error.message, 503, requestId);
    }
    console.error("Gist creation failed.", {
      requestId,
      phase,
      userId: authenticatedUserId,
      mediaCount: mediaKeys.length,
      userAgent: request.headers.get("user-agent"),
      error,
    });
    return errorResponse("We couldn't publish your gist. Please try again.", 500, requestId);
  }
}
