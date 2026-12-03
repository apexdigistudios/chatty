import { supabase } from "@/lib/supabase";

type SmsEventType =
  | "follow"
  | "like"
  | "reply"
  | "mention"
  | "school_feed_update"
  | "campus_confession"
  | "campus_announcement";
type SmsSourceType = "follow" | "post" | "comment" | "confession_comment" | "shoutout" | "confession";

export async function dispatchSmsNotification(
  eventType: SmsEventType,
  sourceType: SmsSourceType,
  entityId: string
): Promise<void> {
  try {
    const { data, error } = await supabase.auth.getSession();
    const accessToken = data.session?.access_token;
    if (error || !accessToken) {
      console.warn("SMS notification was not dispatched because the session is unavailable.");
      return;
    }

    const response = await fetch("/api/sms/notify", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ eventType, sourceType, entityId }),
      cache: "no-store",
    });
    if (!response.ok) {
      console.warn("SMS notification dispatch was rejected.", { eventType, sourceType, status: response.status });
    }
  } catch (error) {
    console.warn("SMS notification dispatch failed.", { eventType, sourceType, error });
  }
}
