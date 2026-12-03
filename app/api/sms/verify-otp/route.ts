import {
  authenticateSmsRequest,
  readRequestBody,
  smsErrorResponse,
  smsJson,
  verifyOtpHash,
} from "@/lib/smsServer";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  try {
    const [{ userId, serviceClient }, body] = await Promise.all([
      authenticateSmsRequest(request),
      readRequestBody(request),
    ]);
    if (typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) {
      return smsJson("Enter the 6-digit verification code.", 400);
    }

    const { data: otp, error: otpError } = await serviceClient
      .from("phone_otps")
      .select("id, code_hash, expires_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string; code_hash: string; expires_at: string }>();
    if (otpError) throw new Error(otpError.message);
    if (!otp || Date.parse(otp.expires_at) <= Date.now()) {
      return smsJson("That code has expired. Request a new one.", 400);
    }

    const { data: attempts, error: attemptError } = await serviceClient.rpc(
      "consume_phone_otp_attempt",
      { p_user_id: userId, p_otp_id: otp.id },
    );
    if (attemptError) throw new Error(attemptError.message);
    if (!attempts) return smsJson("Too many incorrect attempts. Request a new code.", 429);
    if (!verifyOtpHash(userId, body.code, otp.code_hash)) {
      return smsJson("That code isn’t correct. Check it and try again.", 400);
    }

    const { error: completeError } = await serviceClient.rpc("complete_phone_verification", {
      p_user_id: userId,
      p_otp_id: otp.id,
    });
    if (completeError) throw new Error(completeError.message);
    return smsJson("Your phone is verified and SMS consent is active.");
  } catch (error) {
    return smsErrorResponse(error);
  }
}
