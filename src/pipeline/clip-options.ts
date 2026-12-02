// Video clip options for one story of an episode: what the stock libraries find for a search
// phrase, and which result the app would pick, without making anything. It needs only a written
// script, so it never asks HeyGen for anything. While a step-by-step episode waits at its video
// clips stop, the owner can also choose one of the results for the story, or none.
import { ActionError } from "../errors";
import { services } from "../services";
import type { FootageCandidate, FootageProvider } from "../services/types";
import { store } from "../store";
import type { Footage, Run, StoryPart } from "../types";
import { fallbackTerm, searchFootage, takeStill, takeVideo } from "./footage";
import { isRunning } from "./run";

export type ClipKind = "video" | "photo";

export type ClipOptions = {
  /** The story's number in the script, from 1. */
  n: number;
  part: StoryPart;
  term: string;
  kind: ClipKind;
  /** What the story has now, when the episode has looked for clips. */
  current?: Footage;
  /** The libraries searched, in order. */
  libraries: FootageProvider[];
  candidates: FootageCandidate[];
  /** The result an episode would get for this search, when one fits. */
  pick?: { provider: FootageProvider; id: string };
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
  if (run.status !== "paused" || run.pausedAt !== "clips")
    return 'A clip can be chosen while a step-by-step episode waits at its video clips step (start one with "Step by step" next to Run now). Here you can only look at what a search finds.';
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
  let term = (ask.term ?? "").trim().slice(0, 100) || current?.term || "";
  if (!term) {
    // The same way an episode gets its search phrase: from the writing service, or else from the headline.
    try {
      term = (await svc.writer.footageTerms?.([{ headline: part.headline, text: part.text }], ai))?.[0] ?? "";
    } catch {}
    term ||= fallbackTerm(part.headline);
  }
  const whyNot = chooseBlocked(run, part.storyId);
  const base = { n, part, term, kind, ...(current ? { current } : {}), canChoose: !whyNot, ...(whyNot ? { whyNot } : {}) };
  const libraries = await svc.footage.providers();
  if (!libraries.length) return { ...base, libraries, candidates: [], problems: ["No Pixabay or Pexels key is saved, so nothing can be searched. Add a free Pixabay key in Settings."] };
  const { pick, found, problems } = await searchFootage(kind, term, part, ai, true);
  return { ...base, libraries, candidates: found, ...(pick ? { pick: { provider: pick.provider, id: pick.id } } : {}), problems };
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
  const f = run.footage!.find((x) => x.storyId === part.storyId)!;
  if ("none" in choice) {
    if (f.imageId) await store.deleteImage(f.imageId).catch(() => {});
    Object.assign(f, { kind: "none", provider: undefined, credit: undefined, pageUrl: undefined, preview: undefined, file: undefined, seconds: undefined, imageId: undefined, from: undefined, to: undefined, note: "Removed by you.", chosenBy: "you" });
    await store.saveRun(run);
    return { run, message: `Story ${n} will be shown without a video clip or photo.` };
  }
  const kind: ClipKind = choice.kind === "photo" ? "photo" : "video";
  const term = String(choice.term ?? "").trim().slice(0, 100);
  const provider = (await services().footage.providers()).find((p) => p === choice.provider);
  if (!provider || !term || !choice.id) throw new ActionError("Choose one of the search results.", 400);
  let found: FootageCandidate[];
  try {
    found = await services().footage.search(provider, kind, term);
  } catch (e) {
    throw new ActionError(`The library could not be searched again (${plain(e)}). Nothing was changed.`, 409);
  }
  const pick = found.find((c) => c.id === String(choice.id));
  if (!pick) throw new ActionError(`That result is no longer among what the library finds for "${term}". Search again and choose another. Nothing was changed.`, 409);
  try {
    if (kind === "video") await takeVideo(run, f, pick);
    else await takeStill(f, pick);
  } catch (e) {
    throw new ActionError(`That ${kind === "video" ? "video clip" : "photo"} could not be used (${plain(e)}). Nothing was changed.`, 409);
  }
  Object.assign(f, { term, chosenBy: "you" });
  await store.saveRun(run);
  return { run, message: `Story ${n} now has the ${kind === "video" ? "video clip" : "photo"} by ${pick.credit}.` };
}
