// Emails the owner about server problems (FR-21): disk filling up, a failed backup.
import { config, log } from "../config";
import { services } from "../services";
import { store } from "../store";

export async function notifyOwner(subject: string, text: string) {
  const to = (await store.settings()).alertEmail;
  if (!to) {
    log.info(`owner not emailed (no alert email set): ${subject}`);
    return;
  }
  try {
    await services().mail.send(to, `Daily News Video: ${subject}`, `${text}${config.publicUrl ? `\n\nOpen: ${config.publicUrl}/server` : ""}`);
  } catch {
    log.info(`alert email "${subject}" could not be sent`);
  }
}
