import {
  authenticateSmsRequest,
  smsErrorResponse,
  smsJson,
  readRequestBody,
} from "@/lib/smsServer";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  try {
    const { userId, serviceClient } = await authenticateSmsRequest(request);
    const { data, error } = await serviceClient
      .from("profiles")
      .select("phone_number, phone_verified, sms_consent, sms_consent_at")
      .eq("id", userId)
      .maybeSingle<{
        phone_number: string | null;
        phone_verified: boolean;
        sms_consent: boolean;
        sms_consent_at: string | null;
      }>();
    if (error) throw new Error(error.message);
    if (!data) return smsJson("Your profile could not be found.", 404);
    return Response.json({
      phoneNumber: data.phone_number,
      phoneVerified: data.phone_verified,
      smsConsent: data.sms_consent,
      consentAt: data.sms_consent_at,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return smsErrorResponse(error);
  }
}

export async function PATCH(request: Request): Promise<Response> {
  try {
    const [{ userId, serviceClient }, body] = await Promise.all([
      authenticateSmsRequest(request),
      readRequestBody(request),
    ]);
    if (typeof body.smsConsent !== "boolean") {
      return smsJson("Choose whether you want GistMe SMS alerts.", 400);
    }

    const { data: profile, error: profileError } = await serviceClient
      .from("profiles")
      .select("phone_verified, phone_number")
      .eq("id", userId)
      .maybeSingle<{ phone_verified: boolean; phone_number: string | null }>();
    if (profileError) throw new Error(profileError.message);
    if (!profile?.phone_verified || !profile.phone_number) {
      return smsJson("Verify a phone number before enabling SMS alerts.", 400);
    }

    const { error } = await serviceClient
      .from("profiles")
      .update({
        sms_consent: body.smsConsent,
        ...(body.smsConsent ? { sms_consent_at: new Date().toISOString() } : {}),
      })
      .eq("id", userId);
    if (error) throw new Error(error.message);
    return smsJson(body.smsConsent ? "SMS alerts are on." : "SMS alerts are off.");
  } catch (error) {
    return smsErrorResponse(error);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  try {
    const { userId, serviceClient } = await authenticateSmsRequest(request);
    const { error } = await serviceClient
      .from("profiles")
      .update({
        phone_number: null,
        phone_verified: false,
        sms_consent: false,
        sms_consent_at: null,
      })
      .eq("id", userId);
    if (error) throw new Error(error.message);
    const { error: otpError } = await serviceClient.from("phone_otps").delete().eq("user_id", userId);
    if (otpError) throw new Error(otpError.message);
    return smsJson("Your phone number was removed.");
  } catch (error) {
    return smsErrorResponse(error);
  }
}
