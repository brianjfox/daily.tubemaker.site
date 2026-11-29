// Alert emails through nodemailer, for the Bun entry only (it needs Node's sockets and disk).
import nodemailer from "nodemailer";
import type { Mailer } from "./mailer";

/** Give up on an email server that does not answer, so a wrong name or port is reported in seconds. */
const TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 };

export const nodemailerMailer: Mailer = async ({ smtp, smtpUrl, from, to, subject, text }) => {
  const t = smtp
    ? nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        // tls: encrypted from the first byte; starttls: must switch to encryption before signing in; none: never.
        secure: smtp.security === "tls",
        requireTLS: smtp.security === "starttls",
        ignoreTLS: smtp.security === "none",
        ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.password } } : {}),
        ...TIMEOUTS,
      })
    : nodemailer.createTransport({ url: smtpUrl, ...TIMEOUTS });
  try {
    await t.sendMail({ from, to, subject, text });
  } finally {
    t.close();
  }
};
