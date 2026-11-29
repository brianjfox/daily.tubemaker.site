// Alert emails through nodemailer, for the Bun entry only (it needs Node's sockets and disk).
import nodemailer from "nodemailer";
import type { Mailer } from "./mailer";

export const nodemailerMailer: Mailer = async ({ smtpUrl, from, to, subject, text }) => {
  const t = nodemailer.createTransport(smtpUrl);
  await t.sendMail({ from, to, subject, text });
};
