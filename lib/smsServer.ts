import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

export class SmsApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "SmsApiError";
  }
}

export interface SmsRequestContext {
  userId: string;
  serviceClient: SupabaseClient;
}

export async function authenticateSmsRequest(request: Request): Promise<SmsRequestContext> {
  const accessToken = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) throw new SmsApiError("Please sign in to manage SMS alerts.", 401);

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anonKey || !serviceRoleKey) {
    throw new SmsApiError("SMS settings are not available right now.", 503);
  }

  const authClient = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const { data, error } = await authClient.auth.getUser(accessToken);
  if (error || !data.user) throw new SmsApiError("Your sign-in session has expired. Please sign in again.", 401);

  return {
    userId: data.user.id,
    serviceClient: createClient(url, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    }),
  };
}

export function smsJson(message: string, status = 200, data?: Record<string, unknown>): Response {
  return Response.json(data ? { ...data, message } : { message }, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export function smsErrorResponse(error: unknown): Response {
  if (error instanceof SmsApiError) return smsJson(error.message, error.status);
  console.error("SMS request failed.", error);
  return smsJson("SMS alerts could not be updated. Please try again.", 500);
}

export function normalizeGhanaPhoneNumber(value: unknown): string {
  if (typeof value !== "string") throw new SmsApiError("Enter a Ghana mobile number.", 400);
  const digits = value.trim().replace(/[\s()-]/g, "");
  if (/^0\d{9}$/.test(digits)) return `+233${digits.slice(1)}`;
  if (/^(?:\+?233)\d{9}$/.test(digits)) return `+${digits.replace(/^\+/, "")}`;
  throw new SmsApiError("Enter a Ghana mobile number such as 0241234567 or +233241234567.", 400);
}

function hashOtp(userId: string, code: string): string {
  const secret = process.env.SMS_OTP_HASH_SECRET;
  if (!secret || secret.length < 32) {
    throw new SmsApiError("SMS verification is not configured. Please contact support.", 503);
  }
  return createHmac("sha256", secret).update(`${userId}:${code}`).digest("hex");
}

export function createOtp(userId: string): { code: string; codeHash: string } {
  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  return { code, codeHash: hashOtp(userId, code) };
}

export function verifyOtpHash(userId: string, code: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashOtp(userId, code), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function isSailupConfigured(): boolean {
  return Boolean(process.env.SAILUP_API_KEY && process.env.SAILUP_SENDER_ID);
}

export type SmsTemplate =
  | "like"
  | "follow"
  | "reply"
  | "mention"
  | "school_feed_update"
  | "campus_confession"
  | "campus_announcement";

const smsNameSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

interface SmsBodyOptions {
  template: SmsTemplate;
  recipientName: string;
  actorName?: string;
  count?: number;
  timeAgo?: string;
}

function cleanDisplayName(value: string | undefined, fallback: string): string {
  return (value ?? fallback)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim() || fallback;
}

function takeUtf16Units(value: string, units: number): string {
  let result = "";
  let used = 0;
  for (const { segment } of smsNameSegmenter.segment(value)) {
    if (used + segment.length > units) break;
    result += segment;
    used += segment.length;
  }
  return result.trim();
}

function renderSmsTemplate(
  template: SmsTemplate,
  recipientName: string,
  actorName: string,
  count: number,
  timeAgo: string
): string {
  switch (template) {
    case "like":
      return count === 1
        ? `${recipientName}, ${actorName} liked your post on GistMe.`
        : `${recipientName}, you have ${count} new likes on GistMe.`;
    case "follow":
      return count === 1
        ? `${recipientName}, ${actorName} followed you on GistMe.`
        : `${recipientName}, you have ${count} new followers on GistMe.`;
    case "reply":
      return `${recipientName}, ${actorName} replied to your comment (${timeAgo}).`;
    case "mention":
      return `${recipientName}, ${actorName} mentioned you on GistMe.`;
    case "school_feed_update":
      return `${recipientName}, ${count} new updates were posted on your school feed.`;
    case "campus_confession":
      return `${recipientName}, a new confession was posted on your campus feed.`;
    case "campus_announcement":
      return `${recipientName}, a campus announcement was posted.`;
  }
}

export function formatSmsBody(options: SmsBodyOptions): string {
  const recipient = cleanDisplayName(options.recipientName, "Student");
  const actor = cleanDisplayName(options.actorName, "A student");
  const count = Math.max(0, Math.floor(options.count ?? 1));
  const timeAgo = cleanDisplayName(options.timeAgo, "now");
  let recipientUnits = 32;
  let actorUnits = 32;
  let body = "";
  const usesActor =
    options.template === "reply" ||
    options.template === "mention" ||
    ((options.template === "like" || options.template === "follow") && count === 1);

  for (;;) {
    body = renderSmsTemplate(
      options.template,
      takeUtf16Units(recipient, recipientUnits),
      takeUtf16Units(actor, actorUnits),
      count,
      timeAgo,
    );
    const unicodeMessage = /[^\u0000-\u007f]/.test(body);
    const limit = unicodeMessage ? 69 : 160;
    if (body.length <= limit) break;
    if (usesActor && actorUnits > 4) {
      actorUnits = Math.max(4, actorUnits - 1);
    } else if (recipientUnits > 4) {
      recipientUnits = Math.max(4, recipientUnits - 1);
    } else {
      break;
    }
  }

  const limit = /[^\u0000-\u007f]/.test(body) ? 69 : 160;
  return body.length <= limit ? body : takeUtf16Units(body, limit);
}

export async function sendSailupSms(to: string | string[], body: string): Promise<void> {
  const apiKey = process.env.SAILUP_API_KEY;
  const senderId = process.env.SAILUP_SENDER_ID;
  if (!apiKey || !senderId) {
    throw new SmsApiError("SMS delivery is not configured. Please contact support.", 503);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch("https://api.sailup.io/v1/sms/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: Buffer.from(JSON.stringify({ from: senderId, to: Array.isArray(to) ? to : [to], body }), "utf8"),
      cache: "no-store",
      signal: controller.signal,
    });
    if (response.status !== 202) {
      console.error("Sailup rejected an SMS request.", { status: response.status });
      throw new SmsApiError("Sailup could not accept this SMS. Please try again later.", 502);
    }
  } catch (error) {
    if (error instanceof SmsApiError) throw error;
    console.error("Sailup SMS request failed.", error);
    throw new SmsApiError("SMS delivery failed. Check your connection and try again.", 502);
  } finally {
    clearTimeout(timeout);
  }
}

export async function readRequestBody(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new SmsApiError("The SMS request was invalid.", 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SmsApiError("The SMS request was invalid.", 400);
  }
  return body as Record<string, unknown>;
}
