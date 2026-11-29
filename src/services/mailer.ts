// How alert emails leave the app, chosen by the entry: nodemailer on Bun.
/** An email server as entered in Settings. */
export type SmtpServer = { host: string; port: number; security: "starttls" | "tls" | "none"; user: string; password: string };
/** One email, with the server to send it through: the one from Settings, or a connection address (SMTP_URL). */
export type Mail = { smtp?: SmtpServer; smtpUrl?: string; from: string; to: string; subject: string; text: string };
export type Mailer = (mail: Mail) => Promise<void>;

let chosen: Mailer | undefined;
export function useMailer(m: Mailer) {
  chosen = m;
}
export function mailer(): Mailer {
  if (!chosen) throw new Error("no mailer chosen: the entry calls useMailer");
  return chosen;
}
