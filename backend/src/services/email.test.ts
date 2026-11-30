import assert from "node:assert/strict";
import test from "node:test";
import { EmailConfigurationError, getSmtpConfiguration } from "./email.js";

test("requires complete SMTP configuration before password recovery", () => {
  const keys = ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"] as const;
  const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    assert.throws(() => getSmtpConfiguration(), EmailConfigurationError);

    process.env.SMTP_HOST = "smtp.example.test";
    process.env.SMTP_PORT = "587";
    process.env.SMTP_SECURE = "false";
    process.env.SMTP_USER = "mailer";
    process.env.SMTP_PASSWORD = "not-a-real-secret";
    process.env.EMAIL_FROM = "Connect <no-reply@example.test>";
    assert.deepEqual(getSmtpConfiguration(), {
      host: "smtp.example.test",
      port: 587,
      secure: false,
      user: "mailer",
      password: "not-a-real-secret",
      from: "Connect <no-reply@example.test>",
    });

    process.env.SMTP_PORT = "invalid";
    assert.throws(() => getSmtpConfiguration(), EmailConfigurationError);
  } finally {
    for (const key of keys) {
      const value = original[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
