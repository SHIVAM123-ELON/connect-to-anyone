import nodemailer from "nodemailer";

type SmtpConfiguration = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from: string;
};

export class EmailConfigurationError extends Error {}

export function getSmtpConfiguration(): SmtpConfiguration {
  const { SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD, EMAIL_FROM } = process.env;
  const port = Number(SMTP_PORT);
  if (
    !SMTP_HOST ||
    !SMTP_USER ||
    !SMTP_PASSWORD ||
    !EMAIL_FROM ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    (SMTP_SECURE !== "true" && SMTP_SECURE !== "false")
  ) {
    throw new EmailConfigurationError("Password reset email is not configured. Configure SMTP settings.");
  }
  return {
    host: SMTP_HOST,
    port,
    secure: SMTP_SECURE === "true",
    user: SMTP_USER,
    password: SMTP_PASSWORD,
    from: EMAIL_FROM,
  };
}

export async function sendPasswordResetEmail(to: string, resetUrl: string) {
  const config = getSmtpConfiguration();
  const escapedResetUrl = resetUrl
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: !config.secure,
    auth: { user: config.user, pass: config.password },
  });
  await transporter.sendMail({
    from: config.from,
    to,
    subject: "Reset your Connect to Anyone password",
    text: [
      "We received a request to reset the password for your Connect to Anyone account.",
      "",
      `Use this one-time link within 30 minutes: ${resetUrl}`,
      "",
      "If you did not request this, you can ignore this email.",
    ].join("\n"),
    html: `<p>We received a request to reset the password for your Connect to Anyone account.</p><p><a href="${escapedResetUrl}">Reset your password</a></p><p>This one-time link expires in 30 minutes. If you did not request this, you can ignore this email.</p>`,
  });
}
