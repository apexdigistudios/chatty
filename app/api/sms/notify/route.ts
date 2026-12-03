import {
  authenticateSmsRequest,
  formatSmsBody,
  isSailupConfigured,
  readRequestBody,
  sendSailupSms,
  smsErrorResponse,
  smsJson,
} from "@/lib/smsServer";

export const runtime = "nodejs";

type EventType =
  | "follow"
  | "like"
  | "reply"
  | "mention"
  | "school_feed_update"
  | "campus_confession"
  | "campus_announcement";
type SourceType = "follow" | "post" | "comment" | "confession_comment" | "shoutout" | "confession";

interface NotificationTarget {
  id: string;
  eventKey: string;
  actorName?: string;
  occurredAt?: string;
  schoolId?: string | null;
  lastSmsSentAt?: string | null;
}

interface SmsRecipient {
  phone_number: string;
  username: string;
  recipient_name: string;
  school_id: string | null;
  last_sms_sent_at: string | null;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i.test(value);
}

function isEventType(value: unknown): value is EventType {
  return value === "follow" || value === "like" || value === "reply" ||
    value === "mention" || value === "school_feed_update" ||
    value === "campus_confession" || value === "campus_announcement";
}

function isSourceType(value: unknown): value is SourceType {
  return value === "follow" || value === "post" || value === "comment" ||
    value === "confession_comment" || value === "shoutout" || value === "confession";
}

function extractMentionedHandles(content: string): string[] {
  return [...new Set(
    [...content.matchAll(/@([\p{L}\p{N}_.-]{1,32})/gu)].map((match) => match[1]!)
  )].slice(0, 10);
}

async function getActorDisplayName(
  serviceClient: Awaited<ReturnType<typeof authenticateSmsRequest>>["serviceClient"],
  actorId: string
): Promise<string> {
  const { data, error } = await serviceClient
    .from("profiles")
    .select("username, full_name")
    .eq("id", actorId)
    .maybeSingle<{ username: string; full_name: string | null }>();
  if (error) throw new Error(error.message);
  return data?.full_name?.trim() || data?.username || "A student";
}

function timeAgo(value: string | undefined): string {
  if (!value) return "now";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "now";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

async function loadNotificationTargets(
  serviceClient: Awaited<ReturnType<typeof authenticateSmsRequest>>["serviceClient"],
  actorId: string,
  eventType: EventType,
  sourceType: SourceType,
  entityId: string
): Promise<NotificationTarget[]> {
  const targets: NotificationTarget[] = [];

  if (eventType === "follow") {
    const { data, error } = await serviceClient
      .from("follows")
      .select("follower_id, following_id, created_at")
      .eq("id", entityId)
      .maybeSingle<{ follower_id: string; following_id: string; created_at: string }>();
    if (error) throw new Error(error.message);
    if (data?.follower_id === actorId && data.following_id !== actorId) {
      const actorName = await getActorDisplayName(serviceClient, actorId);
      targets.push({
        id: data.following_id,
        eventKey: `follow:${entityId}:${data.following_id}`,
        actorName,
        occurredAt: data.created_at,
      });
    }
    return targets;
  }

  if (eventType === "like") {
    if (sourceType !== "post") return targets;
    const { data: like, error: likeError } = await serviceClient
      .from("likes")
      .select("user_id, post_id, created_at")
      .eq("id", entityId)
      .maybeSingle<{ user_id: string; post_id: string; created_at: string }>();
    if (likeError) throw new Error(likeError.message);
    if (!like || like.user_id !== actorId) return targets;

    const { data: post, error: postError } = await serviceClient
      .from("posts")
      .select("user_id")
      .eq("id", like.post_id)
      .maybeSingle<{ user_id: string }>();
    if (postError) throw new Error(postError.message);
    if (post && post.user_id !== actorId) {
      const actorName = await getActorDisplayName(serviceClient, actorId);
      targets.push({
        id: post.user_id,
        eventKey: `like:${entityId}:${post.user_id}`,
        actorName,
        occurredAt: like.created_at,
      });
    }
    return targets;
  }

  if (eventType === "reply") {
    if (sourceType !== "comment" && sourceType !== "confession_comment") return targets;
    const table = sourceType === "comment" ? "comments" : "confession_comments";
    const parentKey = sourceType === "comment" ? "post_id" : "confession_id";
    const { data: comment, error: commentError } = await serviceClient
      .from(table)
      .select(`user_id, parent_id, created_at, ${parentKey}`)
      .eq("id", entityId)
      .maybeSingle<{
        user_id: string;
        parent_id: string | null;
        created_at: string;
        post_id?: string;
        confession_id?: string;
      }>();
    if (commentError) throw new Error(commentError.message);
    if (!comment || comment.user_id !== actorId) return targets;

    let recipientId: string | null = null;
    if (comment.parent_id) {
      const { data: parent, error: parentError } = await serviceClient
        .from(table)
        .select("user_id")
        .eq("id", comment.parent_id)
        .maybeSingle<{ user_id: string }>();
      if (parentError) throw new Error(parentError.message);
      recipientId = parent?.user_id ?? null;
    } else if (sourceType === "comment" && comment.post_id) {
      const { data: post, error: postError } = await serviceClient
        .from("posts")
        .select("user_id")
        .eq("id", comment.post_id)
        .maybeSingle<{ user_id: string }>();
      if (postError) throw new Error(postError.message);
      recipientId = post?.user_id ?? null;
    } else if (comment.confession_id) {
      const { data: confession, error: confessionError } = await serviceClient
        .from("confessions")
        .select("author_id")
        .eq("id", comment.confession_id)
        .maybeSingle<{ author_id: string }>();
      if (confessionError) throw new Error(confessionError.message);
      recipientId = confession?.author_id ?? null;
    }

    if (recipientId && recipientId !== actorId) {
      const actorName = await getActorDisplayName(serviceClient, actorId);
      targets.push({
        id: recipientId,
        eventKey: `reply:${sourceType}:${entityId}:${recipientId}`,
        actorName,
        occurredAt: comment.created_at,
      });
    }
    return targets;
  }

  if (eventType === "mention") {
    if (sourceType === "shoutout") {
      const { data, error } = await serviceClient
        .from("shoutouts")
        .select("sender_id, recipient_user_id")
        .eq("id", entityId)
        .maybeSingle<{ sender_id: string; recipient_user_id: string | null }>();
      if (error) throw new Error(error.message);
      if (data?.sender_id === actorId && data.recipient_user_id && data.recipient_user_id !== actorId) {
        const actorName = await getActorDisplayName(serviceClient, actorId);
        targets.push({
          id: data.recipient_user_id,
          eventKey: `mention:shoutout:${entityId}:${data.recipient_user_id}`,
          actorName,
        });
      }
      return targets;
    }

    if (sourceType !== "post" && sourceType !== "comment" && sourceType !== "confession_comment") {
      return targets;
    }
    const table = sourceType === "post"
      ? "posts"
      : sourceType === "comment"
        ? "comments"
        : "confession_comments";
    const { data, error } = await serviceClient
      .from(table)
      .select("user_id, content, created_at")
      .eq("id", entityId)
      .maybeSingle<{ user_id: string; content: string; created_at: string }>();
    if (error) throw new Error(error.message);
    if (!data || data.user_id !== actorId) return targets;

    const handles = extractMentionedHandles(data.content);
    if (handles.length === 0) return targets;
    const { data: mentionedProfiles, error: profilesError } = await serviceClient
      .from("profiles")
      .select("id, username")
      .in("username", handles)
      .neq("id", actorId)
      .returns<Array<{ id: string; username: string }>>();
    if (profilesError) throw new Error(profilesError.message);
    const actorName = mentionedProfiles?.length
      ? await getActorDisplayName(serviceClient, actorId)
      : null;
    if (!actorName) return targets;
    for (const profile of mentionedProfiles ?? []) {
      targets.push({
        id: profile.id,
        eventKey: `mention:${sourceType}:${entityId}:${profile.id}`,
        actorName,
        occurredAt: data.created_at,
      });
    }
    return targets;
  }

  if (eventType === "school_feed_update") {
    if (sourceType !== "post") return targets;
    const { data: post, error: postError } = await serviceClient
      .from("posts")
      .select("user_id, school_id, status")
      .eq("id", entityId)
      .maybeSingle<{ user_id: string; school_id: string | null; status: string }>();
    if (postError) throw new Error(postError.message);
    if (!post || post.user_id !== actorId || post.status !== "active" || !post.school_id) return targets;

    const { data: members, error: membersError } = await serviceClient
      .from("profiles")
      .select("id, last_sms_sent_at")
      .eq("school_id", post.school_id)
      .eq("phone_verified", true)
      .eq("sms_consent", true)
      .not("phone_number", "is", null)
      .neq("id", actorId)
      .returns<Array<{ id: string; last_sms_sent_at: string | null }>>();
    if (membersError) throw new Error(membersError.message);
    for (const member of members ?? []) {
      targets.push({
        id: member.id,
        eventKey: `school_feed_update:${entityId}:${member.id}`,
        schoolId: post.school_id,
        lastSmsSentAt: member.last_sms_sent_at,
      });
    }
    return targets;
  }

  if (eventType === "campus_confession") {
    if (sourceType !== "confession") return targets;
    const { data: confession, error: confessionError } = await serviceClient
      .from("confessions")
      .select("author_id, school_id, moderation_status")
      .eq("id", entityId)
      .maybeSingle<{ author_id: string | null; school_id: string | null; moderation_status: string }>();
    if (confessionError) throw new Error(confessionError.message);
    if (
      !confession ||
      confession.author_id !== actorId ||
      confession.moderation_status !== "APPROVED" ||
      !confession.school_id
    ) return targets;

    const { data: members, error: membersError } = await serviceClient
      .from("profiles")
      .select("id")
      .eq("school_id", confession.school_id)
      .eq("phone_verified", true)
      .eq("sms_consent", true)
      .not("phone_number", "is", null)
      .neq("id", actorId)
      .returns<Array<{ id: string }>>();
    if (membersError) throw new Error(membersError.message);
    for (const member of members ?? []) {
      targets.push({
        id: member.id,
        eventKey: `campus_confession:${entityId}:${member.id}`,
      });
    }
    return targets;
  }

  if (eventType === "campus_announcement") {
    if (sourceType !== "post") return targets;
    const { data: post, error: postError } = await serviceClient
      .from("posts")
      .select("user_id, is_campus_announcement, campus_announcement_school_id")
      .eq("id", entityId)
      .maybeSingle<{
        user_id: string;
        is_campus_announcement: boolean;
        campus_announcement_school_id: string | null;
      }>();
    if (postError) throw new Error(postError.message);
    if (
      !post ||
      post.user_id !== actorId ||
      !post.is_campus_announcement ||
      !post.campus_announcement_school_id
    ) return targets;

    const { data: actorProfile, error: actorError } = await serviceClient
      .from("profiles")
      .select("is_admin, role, full_name, username")
      .eq("id", actorId)
      .maybeSingle<{
        is_admin: boolean | null;
        role: string | null;
        full_name: string | null;
        username: string;
      }>();
    if (actorError) throw new Error(actorError.message);
    let authorized = actorProfile?.is_admin === true || actorProfile?.role === "global_admin";
    if (!authorized) {
      const { data: schoolRole, error: roleError } = await serviceClient
        .from("admin_roles")
        .select("id")
        .eq("user_id", actorId)
        .eq("role", "school_moderator")
        .eq("school_id", post.campus_announcement_school_id)
        .maybeSingle<{ id: string }>();
      if (roleError) throw new Error(roleError.message);
      authorized = Boolean(schoolRole);
    }
    if (!authorized) return targets;

    const { data: members, error: membersError } = await serviceClient
      .from("profiles")
      .select("id")
      .eq("school_id", post.campus_announcement_school_id)
      .eq("phone_verified", true)
      .eq("sms_consent", true)
      .not("phone_number", "is", null)
      .neq("id", actorId)
      .returns<Array<{ id: string }>>();
    if (membersError) throw new Error(membersError.message);
    for (const member of members ?? []) {
      targets.push({
        id: member.id,
        eventKey: `announcement:${entityId}:${member.id}`,
        actorName: actorProfile?.full_name?.trim() || actorProfile?.username || "A student",
      });
    }
  }

  return targets;
}

async function claimSmsRecipient(
  serviceClient: Awaited<ReturnType<typeof authenticateSmsRequest>>["serviceClient"],
  target: NotificationTarget
): Promise<SmsRecipient | null> {
  const { data, error } = await serviceClient.rpc("claim_sms_notification", {
    p_user_id: target.id,
    p_event_key: target.eventKey,
  });
  if (error) throw new Error(error.message);
  const recipient = Array.isArray(data) ? data[0] as SmsRecipient | undefined : undefined;
  return recipient?.phone_number && recipient.recipient_name ? recipient : null;
}

async function countEventsSince(
  serviceClient: Awaited<ReturnType<typeof authenticateSmsRequest>>["serviceClient"],
  eventType: EventType,
  recipientId: string,
  schoolId: string | null,
  since: string
): Promise<number> {
  if (eventType === "like") {
    const { count, error } = await serviceClient
      .from("likes")
      .select("id, posts!inner(user_id, status)", { count: "exact", head: true })
      .eq("posts.user_id", recipientId)
      .eq("posts.status", "active")
      .neq("user_id", recipientId)
      .gt("created_at", since);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }
  if (eventType === "follow") {
    const { count, error } = await serviceClient
      .from("follows")
      .select("id", { count: "exact", head: true })
      .eq("following_id", recipientId)
      .neq("follower_id", recipientId)
      .gt("created_at", since);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }
  if (eventType === "school_feed_update" && schoolId) {
    const { count, error } = await serviceClient
      .from("posts")
      .select("id", { count: "exact", head: true })
      .eq("school_id", schoolId)
      .eq("status", "active")
      .neq("user_id", recipientId)
      .gt("created_at", since);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }
  return 1;
}

async function deliverNotification(
  serviceClient: Awaited<ReturnType<typeof authenticateSmsRequest>>["serviceClient"],
  target: NotificationTarget,
  eventType: EventType
): Promise<boolean> {
  let count = 1;
  if (eventType === "school_feed_update") {
    const sentAt = target.lastSmsSentAt ? Date.parse(target.lastSmsSentAt) : null;
    if (sentAt !== null && sentAt > Date.now() - 20 * 60 * 1000) return false;
    count = await countEventsSince(
      serviceClient,
      eventType,
      target.id,
      target.schoolId ?? null,
      target.lastSmsSentAt ?? new Date(Date.now() - 20 * 60 * 1000).toISOString(),
    );
    if (count < 3) return false;
  }

  const recipient = await claimSmsRecipient(serviceClient, target);
  if (!recipient) return false;
  if (eventType === "like" || eventType === "follow") {
    count = await countEventsSince(
      serviceClient,
      eventType,
      target.id,
      recipient.school_id,
      recipient.last_sms_sent_at ?? new Date(Date.now() - 20 * 60 * 1000).toISOString(),
    );
    if (count < 1) return false;
  }

  const message = formatSmsBody({
    template: eventType,
    recipientName: recipient.recipient_name,
    actorName: target.actorName,
    count,
    timeAgo: timeAgo(target.occurredAt),
  });
  await sendSailupSms(recipient.phone_number, message);
  return true;
}

async function deliverTargets(
  serviceClient: Awaited<ReturnType<typeof authenticateSmsRequest>>["serviceClient"],
  targets: NotificationTarget[],
  eventType: EventType
): Promise<number> {
  let sent = 0;
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(20, targets.length) }, async () => {
    while (nextIndex < targets.length) {
      const index = nextIndex++;
      const target = targets[index]!;
      if (await deliverNotification(serviceClient, target, eventType)) sent += 1;
    }
  });
  await Promise.all(workers);
  return sent;
}

export async function POST(request: Request): Promise<Response> {
  try {
    const [{ userId, serviceClient }, body] = await Promise.all([
      authenticateSmsRequest(request),
      readRequestBody(request),
    ]);
    if (
      !isEventType(body.eventType) ||
      !isSourceType(body.sourceType) ||
      !isUuid(body.entityId)
    ) {
      return smsJson("The SMS notification request was invalid.", 400);
    }
    if (!isSailupConfigured()) {
      return smsJson("SMS delivery is not configured. Please contact support.", 503);
    }
    const targets = await loadNotificationTargets(
      serviceClient,
      userId,
      body.eventType,
      body.sourceType,
      body.entityId,
    );
    if (targets.length === 0) return smsJson("No eligible recipient was found.");

    const eventKey = `${body.eventType}:${body.sourceType}:${body.entityId}:${userId}`;
    const { data: firstDispatch, error: dispatchError } = await serviceClient.rpc(
      "claim_sms_notification_event",
      { p_actor_id: userId, p_event_key: eventKey },
    );
    if (dispatchError) throw new Error(dispatchError.message);
    if (firstDispatch !== true) return smsJson("This event was already processed.");

    const sent = await deliverTargets(serviceClient, targets, body.eventType);
    return Response.json({ accepted: sent }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return smsErrorResponse(error);
  }
}
