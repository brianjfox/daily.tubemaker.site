// Video clip options for one story of an episode: what the stock libraries find for a search
// phrase, and which result the app would pick, without making anything. It needs only a written
// script, so it never asks HeyGen for anything. While a step-by-step episode waits at its video
// clips stop, the owner can also choose one of the results for the story, or none. The same can be
// done while a finished video waits for review: only that story's clip is then composed again and
// the clips joined again, from the presenter clips already made.
import { existsSync } from "node:fs";
import { ActionError } from "../errors";
import { services } from "../services";
import type { FootageCandidate, FootageSource } from "../services/types";
import { store } from "../store";
import type { Footage, Run, StoryPart } from "../types";
import { fallbackTerm, searchFootage, takeStill, takeVideo, webMode, webPhrase } from "./footage";
import { isRunning, remakeStory } from "./run";

export type ClipKind = "video" | "photo";

export type ClipOptions = {
  /** The story's number in the script, from 1. */
  n: number;
  part: StoryPart;
  term: string;
  /** What the web was searched for, when it was: the phrase the owner typed, else the story's headline. */
  webTerm?: string;
  kind: ClipKind;
  /** What the story has now, when the episode has looked for clips. */
  current?: Footage;
  /** What was searched, in order: the web first when the show searches it for video, then the libraries. */
  libraries: FootageSource[];
  candidates: FootageCandidate[];
  /** The result an episode would get for this search, when one fits. */
  pick?: { provider: FootageSource; id: string };
  problems: string[];
  /** Whether a result can be chosen for the story now, and why not when it cannot. */
  canChoose: boolean;
  whyNot?: string;
};

const plain = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\.$/, "");

function storyOf(run: Run, n: number): StoryPart {
  if (!run.parts?.length) throw new ActionError("This episode's script is not written yet, so there are no stories to find video clips for.", 409);
  const part = Number.isInteger(n) ? run.parts[n - 1] : undefined;
  if (!part) throw new ActionError(`This episode has no story ${n}; it has ${run.parts.length}.`, 404);
  return part;
}

/** Why a clip cannot be chosen for this episode's stories now ("" when it can). */
export function chooseBlocked(run: Run, storyId?: string): string {
  if (run.status === "review") {
    if (run.mode !== "composite" || !run.clips?.length) return "This episode's video was made by HeyGen with its own background picture, so it shows no video clips and none can be chosen.";
    // Composing again needs every presenter clip; without them HeyGen would have to be asked again.
    if (run.clips.some((c) => !c.raw || !existsSync(c.raw))) return "This episode's presenter clips are no longer on the disk, so its video cannot be put together again with another clip.";
    return "";
  }
  if (run.status !== "paused" || run.pausedAt !== "clips")
    return 'A clip can be chosen while a step-by-step episode waits at its video clips step (start one with "Step by step" next to Run now), or while a finished video waits for review. Here you can only look at what a search finds.';
  if (storyId && !run.footage?.some((f) => f.storyId === storyId)) return "This story is not part of this episode's clip search.";
  return "";
}

/** What a search finds for a story, from every library with a saved key. Nothing is saved. */
export async function clipOptions(run: Run, n: number, ask: { term?: string; kind?: ClipKind } = {}): Promise<ClipOptions> {
  const part = storyOf(run, n);
  const kind: ClipKind = ask.kind === "photo" ? "photo" : "video";
  const current = run.footage?.find((f) => f.storyId === part.storyId);
  const ai = run.show?.ai?.footage;
  const svc = services();
  const typed = (ask.term ?? "").trim().slice(0, 100);
  let term = typed || current?.term || "";
  if (!term) {
    // The same way an episode gets its search phrase: from the writing service, or else from the headline.
    try {
      term = (await svc.writer.footageTerms?.([{ headline: part.headline, text: part.text }], ai))?.[0] ?? "";
    } catch {}
    term ||= fallbackTerm(part.headline);
  }
  const whyNot = chooseBlocked(run, part.storyId);
  const base = { n, part, term, kind, ...(current ? { current } : {}), canChoose: !whyNot, ...(whyNot ? { whyNot } : {}) };
  const web = kind === "video" ? webMode(run.show?.webClips) : undefined;
  const webOn = Boolean(web) && Boolean(svc.footage.webSearch) && !(await svc.footage.webReady?.());
  const libraries: FootageSource[] = [...(webOn ? (["web"] as const) : []), ...(await svc.footage.providers())];
  if (!libraries.length) return { ...base, libraries, candidates: [], problems: ["No Pixabay or Pexels key is saved, so nothing can be searched. Add a free Pixabay key in Settings."] };
  const webTerm = webOn ? typed || webPhrase(part.headline) : undefined;
  const { pick, found, problems } = await searchFootage(kind, term, part, ai, true, web, webTerm);
  return { ...base, ...(webTerm ? { webTerm } : {}), libraries, candidates: found, ...(pick ? { pick: { provider: pick.provider, id: pick.id } } : {}), problems };
}

export type ClipChoice = { none: true } | { provider: string; id: string; kind?: string; term: string };

/**
 * Choose a search result as a story's video clip or photo, or none. Only the library and the
 * result's id are taken from the request: the result itself is looked up again at the library,
 * so no address from outside is ever downloaded.
 */
export async function chooseClip(id: string, n: number, choice: ClipChoice): Promise<{ run: Run; message: string }> {
  const run = await store.getRun(id);
  if (!run) throw new ActionError("Episode not found.", 404);
  const part = storyOf(run, n);
  const blocked = isRunning(id) ? "This episode is being worked on right now." : chooseBlocked(run, part.storyId);
  if (blocked) throw new ActionError(blocked, 409);
  const atReview = run.status === "review";
  let f = run.footage?.find((x) => x.storyId === part.storyId);
  if (!f) {
    // An episode made without a clip search (a show that asks for none, or no library key at the time).
    f = { key: run.clips?.find((c) => c.storyId === part.storyId)?.key ?? `story-${n}`, storyId: part.storyId, kind: "none" };
    run.footage = [...(run.footage ?? []), f];
  }
  const had = f.kind;
  // At review the video is put together again with the change; a photo coming or going changes the story's scene picture.
  const remake = async (message: string) => {
    if (!atReview) return message;
    await remakeStory(run, part.storyId, had === "still" || f!.kind === "still", `Story ${n}'s video clip or photo was changed by you; composing that story again`);
    return `${message} The video is being put together again: only this story is composed again, then the clips are joined. HeyGen is not asked for anything.`;
  };
  if ("none" in choice) {
    if (had === "none") return { run, message: `Story ${n} already has no video clip or photo.` };
    if (f.imageId) await store.deleteImage(f.imageId).catch(() => {});
    Object.assign(f, { kind: "none", provider: undefined, credit: undefined, pageUrl: undefined, preview: undefined, file: undefined, seconds: undefined, imageId: undefined, from: undefined, to: undefined, note: "Removed by you.", chosenBy: "you" });
    await store.saveRun(run);
    return { run, message: await remake(`Story ${n} will be shown without a video clip or photo.`) };
  }
  const kind: ClipKind = choice.kind === "photo" ? "photo" : "video";
  const term = String(choice.term ?? "").trim().slice(0, 100);
  const web = kind === "video" && choice.provider === "web" ? webMode(run.show?.webClips) : undefined;
  const provider = web && services().footage.webSearch ? ("web" as const) : (await services().footage.providers()).find((p) => p === choice.provider);
  if (!provider || !term || !choice.id) throw new ActionError("Choose one of the search results.", 400);
  let found: FootageCandidate[];
  try {
    found = provider === "web" ? (await services().footage.webSearch!(term, web!)).list : await services().footage.search(provider, kind, term);
  } catch (e) {
    throw new ActionError(`${provider === "web" ? "The web" : "The library"} could not be searched again (${plain(e)}). Nothing was changed.`, 409);
  }
  const pick = found.find((c) => c.id === String(choice.id));
  if (!pick) throw new ActionError(`That result is no longer among what ${provider === "web" ? "the web search" : "the library"} finds for "${term}". Search again and choose another. Nothing was changed.`, 409);
  try {
    if (kind === "video") await takeVideo(run, f, pick, { part, term, ai: run.show?.ai?.footage });
    else await takeStill(f, pick);
  } catch (e) {
    throw new ActionError(`That ${kind === "video" ? "video clip" : "photo"} could not be used (${plain(e)}). Nothing was changed.`, 409);
  }
  Object.assign(f, { term, chosenBy: "you" });
  await store.saveRun(run);
  return { run, message: await remake(`Story ${n} now has the ${kind === "video" ? "video clip" : "photo"} by ${pick.credit}.`) };
}
