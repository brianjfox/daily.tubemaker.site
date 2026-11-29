import { splitLeadIn, spokenText } from "../pipeline/script";
import type { Picture, Scene, StoryPart } from "../types";
import { chooseAngles } from "./angles";

export type Plan = { scenes: Scene[]; pictures: Picture[]; lookUsed: "angled" | "straight-on fallback" };

/**
 * The video's scenes in order (FR-24): the sign-on, then for each story a lead-in spoken straight to
 * the camera followed by the story, then the sign-off. The sign-on and sign-off are passed through
 * exactly as written (FR-28). Only the spoken words reach HeyGen: separator lines and markdown are
 * taken out (spokenText). The story uses the presenter's angled look when one is set, otherwise
 * the straight-on look (FR-26). A lead-in shares its story's camera setting and picture.
 */
export function planScenes(input: { date: string; parts: StoryPart[]; signOn: string; signOff: string; avatarId: string; angledAvatarId?: string }): Plan {
  const angles = chooseAngles(input.parts.map((p) => p.storyId), input.date);
  const angled = Boolean(input.angledAvatarId);
  const pictures: Picture[] = [{ key: "room", preset: "wide" }];
  const scenes: Scene[] = [{ kind: "sign_on", preset: "wide", look: "straight", avatarId: input.avatarId, text: spokenText(input.signOn), picture: "room" }];
  input.parts.forEach((part, i) => {
    const key = `story-${i + 1}`;
    const preset = angles[i]!;
    pictures.push({ key, storyId: part.storyId, preset });
    const { leadIn, rest } = splitLeadIn(spokenText(part.text).replace(/\s+/g, " "));
    scenes.push({ kind: "lead_in", storyId: part.storyId, preset, look: "straight", avatarId: input.avatarId, text: leadIn, picture: key });
    if (rest)
      scenes.push({
        kind: "story",
        storyId: part.storyId,
        preset,
        look: angled ? "angled" : "straight",
        avatarId: angled ? input.angledAvatarId! : input.avatarId,
        text: rest,
        picture: key,
      });
  });
  scenes.push({ kind: "sign_off", preset: "wide", look: "straight", avatarId: input.avatarId, text: spokenText(input.signOff), picture: "room" });
  return { scenes, pictures, lookUsed: angled ? "angled" : "straight-on fallback" };
}
