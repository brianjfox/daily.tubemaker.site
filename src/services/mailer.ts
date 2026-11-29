// How alert emails leave the app, chosen by the entry: nodemailer on Bun, Cloudflare's sockets on Workers.
export type Mail = { smtpUrl: string; from: string; to: string; subject: string; text: string };
export type Mailer = (mail: Mail) => Promise<void>;

let chosen: Mailer | undefined;
export function useMailer(m: Mailer) {
  chosen = m;
}
export function mailer(): Mailer {
  if (!chosen) throw new Error("no mailer chosen: the entry calls useMailer");
  return chosen;
}
