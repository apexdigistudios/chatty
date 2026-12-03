import {
  authenticateSmsRequest,
  createOtp,
  normalizeGhanaPhoneNumber,
  readRequestBody,
  sendSailupSms,
  smsErrorResponse,
  smsJson,
} from "@/lib/smsServer";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  try {
    const [{ userId, serviceClient }, body] = await Promise.all([
      authenticateSmsRequest(request),
      readRequestBody(request),
    ]);
    if (body.smsConsent !== true) {
      return smsJson("Agree to receive GistMe SMS alerts before verifying your number.", 400);
    }
    const phoneNumber = normalizeGhanaPhoneNumber(body.phoneNumber);
    const { data: existingProfile, error: profileError } = await serviceClient
      .from("profiles")
      .select("phone_number, phone_verified")
      .eq("id", userId)
      .maybeSingle<{ phone_number: string | null; phone_verified: boolean }>();
    if (profileError) throw new Error(profileError.message);
    if (!existingProfile) return smsJson("Your profile could not be found.", 404);
    if (existingProfile.phone_verified && existingProfile.phone_number === phoneNumber) {
      return smsJson("This phone number is already verified.", 409);
    }

    const { code, codeHash } = createOtp(userId);
    const { data: otp, error: insertError } = await serviceClient
      .from("phone_otps")
      .insert({
        user_id: userId,
        phone_number: phoneNumber,
        code_hash: codeHash,
        expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
      })
      .select("id")
      .single<{ id: string }>();
    if (insertError) {
      if (insertError.message.includes("OTP request limit")) {
        return smsJson("You’ve requested 3 codes this hour. Try again later.", 429);
      }
      throw new Error(insertError.message);
    }

    try {
      await sendSailupSms(
        phoneNumber,
        `Your GistMe verification code is ${code}. It expires in 5 minutes. Don’t share it.`,
      );
    } catch (error) {
      const { error: deleteError } = await serviceClient.from("phone_otps").delete().eq("id", otp.id);
      if (deleteError) console.error("Could not remove an unsent phone OTP.", deleteError.message);
      throw error;
    }

    const { error: touchError } = await serviceClient
      .from("profiles")
      .update({ last_sms_sent_at: new Date().toISOString() })
      .eq("id", userId);
    if (touchError) {
      console.error("Could not update the SMS send timestamp after accepting an OTP.", touchError.message);
    }
    return smsJson("A verification code was sent to your phone.", 200);
  } catch (error) {
    return smsErrorResponse(error);
  }
}
