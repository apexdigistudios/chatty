"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { BellRing, CheckCircle2, Loader2, MessageSquareText, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { supabase } from "@/lib/supabase";
import { springs } from "@/theme/tokens";
import { cn } from "@/utils/cn";

interface SmsSettings {
  phoneNumber: string | null;
  phoneVerified: boolean;
  smsConsent: boolean;
}

interface SmsAlertsCardProps {
  dismissible?: boolean;
}

async function authenticatedFetch(path: string, init?: RequestInit): Promise<Response> {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) {
    throw new Error("Please sign in again to manage SMS alerts.");
  }
  return fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${data.session.access_token}`,
      ...init?.headers,
    },
    cache: "no-store",
  });
}

async function readResponse(response: Response): Promise<{ message?: string; settings?: SmsSettings }> {
  const result: unknown = await response.json().catch(() => null);
  if (!result || typeof result !== "object") {
    throw new Error("The SMS settings service returned an invalid response.");
  }
  const payload = result as { message?: unknown; phoneNumber?: unknown; phoneVerified?: unknown; smsConsent?: unknown };
  if (!response.ok) {
    throw new Error(typeof payload.message === "string" ? payload.message : "Could not update SMS settings.");
  }
  if ("phoneVerified" in payload) {
    return {
      settings: {
        phoneNumber: typeof payload.phoneNumber === "string" ? payload.phoneNumber : null,
        phoneVerified: payload.phoneVerified === true,
        smsConsent: payload.smsConsent === true,
      },
    };
  }
  return { message: typeof payload.message === "string" ? payload.message : undefined };
}

function phoneNumberForInput(value: string | null): string {
  if (!value) return "";
  const digits = value.replace(/\D/g, "");
  return digits.length === 12 && digits.startsWith("233") ? `0${digits.slice(3)}` : value;
}

export function SmsAlertsCard({ dismissible = false }: SmsAlertsCardProps) {
  const [settings, setSettings] = useState<SmsSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [phoneNumber, setPhoneNumber] = useState("");
  const [consentChecked, setConsentChecked] = useState(false);
  const [editingPhone, setEditingPhone] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const otpRefs = useRef<Array<HTMLInputElement | null>>([]);

  const refreshSettings = async () => {
    const response = await authenticatedFetch("/api/sms/settings");
    const result = await readResponse(response);
    if (!result.settings) throw new Error("Could not load SMS settings.");
    setSettings(result.settings);
    setPhoneNumber(phoneNumberForInput(result.settings.phoneNumber));
    setConsentChecked(result.settings.smsConsent);
    setEditingPhone(!result.settings.phoneVerified);
  };

  useEffect(() => {
    let active = true;
    void authenticatedFetch("/api/sms/settings")
      .then(readResponse)
      .then((result) => {
        if (!active) return;
        if (!result.settings) throw new Error("Could not load SMS settings.");
        setSettings(result.settings);
        setPhoneNumber(phoneNumberForInput(result.settings.phoneNumber));
        setConsentChecked(result.settings.smsConsent);
        setEditingPhone(!result.settings.phoneVerified);
      })
      .catch((error: unknown) => {
        if (active) setErrorMessage(error instanceof Error ? error.message : "Could not load SMS settings.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const sendCode = async () => {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const response = await authenticatedFetch("/api/sms/send-otp", {
        method: "POST",
        body: JSON.stringify({ phoneNumber, smsConsent: consentChecked }),
      });
      const result = await readResponse(response);
      setOtp("");
      setOtpSent(true);
      setStatusMessage(result.message ?? "A verification code was sent to your phone.");
      requestAnimationFrame(() => otpRefs.current[0]?.focus());
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not send a verification code.");
    } finally {
      setBusy(false);
    }
  };

  const verifyCode = async () => {
    if (!completeOtp) {
      setErrorMessage("Enter all 6 digits of the verification code.");
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const response = await authenticatedFetch("/api/sms/verify-otp", {
        method: "POST",
        body: JSON.stringify({ code: otp.replace(/\D/g, "") }),
      });
      const result = await readResponse(response);
      await refreshSettings();
      setOtpSent(false);
      setOtp("");
      setEditingPhone(false);
      setStatusMessage(result.message ?? "Your phone is verified.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not verify this code.");
    } finally {
      setBusy(false);
    }
  };

  const toggleConsent = async () => {
    if (!settings?.phoneVerified) return;
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const response = await authenticatedFetch("/api/sms/settings", {
        method: "PATCH",
        body: JSON.stringify({ smsConsent: !settings.smsConsent }),
      });
      const result = await readResponse(response);
      setSettings({ ...settings, smsConsent: !settings.smsConsent });
      setConsentChecked(!settings.smsConsent);
      setStatusMessage(result.message ?? "Your SMS preference was updated.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not update your SMS preference.");
    } finally {
      setBusy(false);
    }
  };

  const removePhone = async () => {
    if (!window.confirm("Remove your phone number and turn off GistMe SMS alerts?")) return;
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const response = await authenticatedFetch("/api/sms/settings", { method: "DELETE" });
      const result = await readResponse(response);
      setSettings({ phoneNumber: null, phoneVerified: false, smsConsent: false });
      setPhoneNumber("");
      setConsentChecked(false);
      setEditingPhone(true);
      setOtpSent(false);
      setOtp("");
      setStatusMessage(result.message ?? "Your phone number was removed.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not remove your phone number.");
    } finally {
      setBusy(false);
    }
  };

  const setDigit = (index: number, value: string) => {
    const digits = value.replace(/\D/g, "");
    if (digits.length > 1) {
      const next = digits.slice(0, 6);
      setOtp(next);
      otpRefs.current[Math.min(next.length, 5)]?.focus();
      return;
    }
    const next = otp.padEnd(6, " ").split("");
    next[index] = digits || " ";
    const compact = next.join("").trimEnd();
    setOtp(compact);
    if (digits && index < 5) otpRefs.current[index + 1]?.focus();
  };
  const completeOtp = otp.replace(/\D/g, "").length === 6;

  if (dismissed) {
    return (
      <button
        type="button"
        onClick={() => setDismissed(false)}
        className="w-full rounded-2xl border border-dashed border-violet-200 px-4 py-3 text-left text-xs font-extrabold text-violet-800 hover:bg-violet-50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-violet-200 dark:border-violet-900 dark:text-violet-300 dark:hover:bg-violet-950/40 dark:focus-visible:ring-violet-900"
      >
        Campus SMS Alerts · Set up later
      </button>
    );
  }

  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={springs.gentle}
      className="relative overflow-hidden rounded-3xl border border-zinc-200/80 bg-white p-4 shadow-[0_12px_36px_-25px_rgba(91,33,182,0.65)] dark:border-zinc-800 dark:bg-zinc-900/90 sm:p-5"
      aria-labelledby="sms-alerts-heading"
    >
      <div className="pointer-events-none absolute -right-10 -top-14 size-36 rounded-full bg-violet-100/70 blur-3xl dark:bg-violet-900/30" />
      <div className="relative">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300">
            <BellRing size={19} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="sms-alerts-heading" className="text-sm font-black text-ink">Campus SMS Alerts</h2>
              <span className="rounded-full bg-violet-50 px-2 py-0.5 text-[9px] font-black uppercase tracking-wide text-violet-800 dark:bg-violet-950/60 dark:text-violet-300">Optional</span>
            </div>
            <p className="mt-1 text-xs leading-5 text-ink-muted">
              Get useful GistMe activity and campus alerts by text, even when you’re off data. We only send high-value alerts; message rates may apply, and you can opt out anytime.
            </p>
          </div>
        </div>

        {loading ? (
          <div className="mt-4 flex min-h-12 items-center justify-center text-violet-800" role="status">
            <Loader2 size={18} className="animate-spin" aria-hidden />
            <span className="sr-only">Loading SMS preferences</span>
          </div>
        ) : settings?.phoneVerified && !editingPhone ? (
          <div className="mt-4 rounded-2xl border border-line bg-page p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-xs font-extrabold text-ink">
                  <CheckCircle2 size={15} className="text-success" aria-hidden />
                  Verified phone
                </p>
                <p className="mt-1 text-sm font-bold text-ink-muted">{settings.phoneNumber}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.smsConsent}
                aria-label="Campus SMS alerts"
                disabled={busy}
                onClick={() => void toggleConsent()}
                className={cn(
                  "relative h-7 w-12 shrink-0 rounded-full p-1 transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-violet-200 disabled:opacity-50",
                  settings.smsConsent ? "bg-violet-700 dark:bg-violet-500" : "bg-zinc-300 dark:bg-zinc-700"
                )}
              >
                <span className={cn(
                  "block size-5 rounded-full bg-white shadow transition-transform",
                  settings.smsConsent && "translate-x-5"
                )} />
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditingPhone(true);
                  setOtpSent(false);
                  setConsentChecked(false);
                  setPhoneNumber("");
                }}
                className="min-h-9 rounded-full border border-line bg-white px-3 text-[11px] font-extrabold text-ink hover:bg-violet-50 disabled:opacity-50 dark:bg-zinc-950/70 dark:hover:bg-violet-950/40"
              >
                Change number
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void removePhone()}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-red-100 bg-white px-3 text-[11px] font-extrabold text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/70 dark:bg-zinc-950/70 dark:text-red-300 dark:hover:bg-red-950/40"
              >
                <Trash2 size={13} aria-hidden />
                Remove number
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <label className="block">
              <span className="mb-1.5 block text-[10px] font-black uppercase tracking-wide text-ink-muted">Ghana mobile number</span>
              <div className="flex min-h-11 w-full min-w-0 items-center rounded-xl border border-zinc-200 bg-zinc-50 transition focus-within:border-purple-500 focus-within:ring-4 focus-within:ring-purple-100 dark:border-zinc-700 dark:bg-zinc-950/70 dark:focus-within:border-purple-400 dark:focus-within:ring-purple-950/60">
                <span className="ml-2 inline-flex h-7 shrink-0 items-center rounded-lg bg-white px-2 text-sm font-extrabold text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                  +233
                </span>
                <input
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={phoneNumber}
                  onChange={(event) => setPhoneNumber(phoneNumberForInput(event.target.value))}
                  placeholder="024 123 4567"
                  maxLength={18}
                  disabled={otpSent || busy}
                  className="min-w-0 flex-1 bg-transparent px-3 text-sm font-bold text-zinc-900 placeholder:text-zinc-400 outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500 disabled:opacity-60"
                />
              </div>
            </label>

            {!otpSent && (
              <>
                <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-violet-100 bg-violet-50/70 p-3 dark:border-violet-900/70 dark:bg-violet-950/30">
                  <input
                    type="checkbox"
                    checked={consentChecked}
                    onChange={(event) => setConsentChecked(event.target.checked)}
                    className="mt-0.5 size-4 shrink-0 accent-violet-700 dark:accent-violet-400"
                  />
                  <span className="text-xs font-bold leading-5 text-ink">
                    I agree to receive GistMe activity &amp; campus alerts via SMS.
                  </span>
                </label>
                <Button
                  type="button"
                  fullWidth
                  size="md"
                  loading={busy}
                  disabled={!phoneNumber.trim() || !consentChecked}
                  leftIcon={<MessageSquareText size={16} aria-hidden />}
                  onClick={() => void sendCode()}
                >
                  Send verification code
                </Button>
              </>
            )}

            <AnimatePresence initial={false}>
              {otpSent && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={springs.gentle}
                  className="overflow-hidden"
                >
                  <p className="mb-2 flex items-center gap-1.5 text-xs font-bold text-ink-muted">
                    <ShieldCheck size={14} className="text-violet-700" aria-hidden />
                    Enter the 6-digit code sent to your phone.
                  </p>
                  <div className="flex min-w-0 justify-between gap-1 sm:gap-1.5" role="group" aria-label="6-digit SMS verification code">
                    {Array.from({ length: 6 }, (_, index) => (
                      <input
                        key={index}
                        ref={(element) => { otpRefs.current[index] = element; }}
                        type="text"
                        inputMode="numeric"
                        autoComplete={index === 0 ? "one-time-code" : "off"}
                        aria-label={`Verification digit ${index + 1}`}
                        value={otp[index]?.trim() ?? ""}
                        onChange={(event) => setDigit(index, event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Backspace" && !otp[index] && index > 0) {
                            otpRefs.current[index - 1]?.focus();
                          }
                        }}
                        onPaste={(event) => {
                          event.preventDefault();
                          const pasted = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
                          setOtp(pasted);
                          otpRefs.current[Math.min(pasted.length, 5)]?.focus();
                        }}
                        maxLength={6}
                        className="h-10 min-w-0 flex-1 rounded-xl border border-zinc-200 bg-zinc-50 text-center text-lg font-black text-zinc-900 outline-none transition focus:relative focus:z-10 focus:scale-105 focus:border-purple-500 focus:ring-4 focus:ring-purple-100 dark:border-zinc-700 dark:bg-zinc-950/70 dark:text-zinc-100 dark:focus:border-purple-400 dark:focus:ring-purple-950/60 sm:h-11"
                      />
                    ))}
                  </div>
                  <Button
                    type="button"
                    fullWidth
                    size="md"
                    loading={busy}
                    className="mt-3"
                    disabled={!completeOtp}
                    onClick={() => void verifyCode()}
                  >
                    Verify &amp; enable alerts
                  </Button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setOtpSent(false);
                      setOtp("");
                      setErrorMessage(null);
                    }}
                    className="mt-2 min-h-9 w-full text-center text-xs font-extrabold text-violet-800 hover:underline disabled:opacity-50 dark:text-violet-300"
                  >
                    Change number
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        {errorMessage && <p role="alert" className="mt-3 rounded-xl bg-red-50 p-2.5 text-xs font-bold text-red-700 dark:bg-red-950/40 dark:text-red-300">{errorMessage}</p>}
        {statusMessage && <p role="status" className="mt-3 rounded-xl bg-emerald-50 p-2.5 text-xs font-bold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">{statusMessage}</p>}
        {dismissible && !settings?.phoneVerified && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setDismissed(true)}
            className="mt-3 min-h-9 w-full text-center text-xs font-bold text-ink-muted hover:text-ink disabled:opacity-50"
          >
            Skip for now
          </button>
        )}
      </div>
    </motion.section>
  );
}
