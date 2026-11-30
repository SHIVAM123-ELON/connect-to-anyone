export class OtpProviderError extends Error {}

type Msg91Response = { type?: string; request_id?: string; message?: string };

function configuration() {
  const authKey = process.env.MSG91_AUTH_KEY;
  const templateId = process.env.MSG91_TEMPLATE_ID;
  if (!authKey || !templateId) {
    throw new OtpProviderError("MSG91 OTP is not configured.");
  }
  return { authKey, templateId };
}

export async function sendOtp(phoneNumber: string) {
  const { authKey, templateId } = configuration();
  const url = new URL("https://control.msg91.com/api/v5/otp");
  url.searchParams.set("template_id", templateId);
  url.searchParams.set("mobile", phoneNumber.replace("+", ""));
  url.searchParams.set("otp_length", "6");
  url.searchParams.set("otp_expiry", "5");
  url.searchParams.set("realTimeResponse", "1");

  const response = await fetch(url, {
    method: "POST",
    headers: { authkey: authKey, "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new OtpProviderError(`MSG91 could not send OTP (HTTP ${response.status}).`);
  }
  const body = (await response.json().catch(() => null)) as Msg91Response | null;
  if (body?.type?.toLowerCase() !== "success" || !body.request_id) {
    throw new OtpProviderError("MSG91 did not accept the OTP request.");
  }
  return body.request_id;
}

export async function verifyOtp(phoneNumber: string, otp: string) {
  const { authKey } = configuration();
  const url = new URL("https://control.msg91.com/api/v5/otp/verify");
  url.searchParams.set("mobile", phoneNumber.replace("+", ""));
  url.searchParams.set("otp", otp);

  const response = await fetch(url, {
    headers: { authkey: authKey },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new OtpProviderError(`MSG91 could not verify OTP (HTTP ${response.status}).`);
  }
  const body = (await response.json().catch(() => null)) as Msg91Response | null;
  return body?.type?.toLowerCase() === "success";
}
