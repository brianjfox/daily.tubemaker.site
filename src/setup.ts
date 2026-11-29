
import { config } from "./config";
import { store } from "./store";
import { applyLegacyFields, defaultShow } from "./shows/store";

/** In trial mode (stand-in services) pick a stand-in avatar and keys, so a run works without set-up. */
export async function seedTrial() {
  if (!config.fake) return;
  const s = await store.settings();
  if (!s.avatarId) await store.saveSettings({ ...s, avatarId: "avatar-anna", voiceId: "voice-clear" });
  if (!(await defaultShow()).avatarId) await applyLegacyFields({ avatarId: "avatar-anna", voiceId: "voice-clear" });
  const saved = await store.secretStatus();
  if (!saved.problem && !("heygenKey" in saved.endings)) await store.saveSecrets({ heygenKey: "stand-in-key", youtubeRefreshToken: "fake-refresh-token" });
}

