// Pages for a story's video clip options, the list of stories and their clips on the episode page,
// and the box an episode shows while it waits at a step-by-step stop.
import type { ClipOptions } from "../pipeline/clip-options";
import { chooseBlocked } from "../pipeline/clip-options";
import { sourceName } from "../pipeline/footage";
import { CHECKPOINTS, CHECKPOINT_TEXT, type Footage, type Run } from "../types";
import { Flash, Page } from "./layout";

const SEARCHED = { web: "the web (through Venice)", pexels: "Pexels", pixabay: "Pixabay" } as const;
const at = (run: Run) => `/episodes/${encodeURIComponent(run.id)}`;

/** While a step-by-step episode waits: what was made, what approving does, and the buttons. */
export function PausedPanel({ run }: { run: Run }) {
  if (run.status !== "paused" || !run.pausedAt) return null;
  const t = CHECKPOINT_TEXT[run.pausedAt];
  const where =
    run.pausedAt === "stories"
      ? "They are listed under Sources used, below."
      : run.pausedAt === "script"
        ? "Read it below; you can edit it there, and look at video clip options for each story. Nothing has been sent to HeyGen."
        : run.pausedAt === "clips"
          ? "They are listed under Video clips, below; open a story's options to choose another clip or none. Nothing has been sent to HeyGen."
          : "They are under Scenes and graphics, below. Nothing has been sent to HeyGen yet.";
  return (
    <div class="notice warn" data-testid="paused">
      <strong>
        Step {CHECKPOINTS.indexOf(run.pausedAt) + 1} of {CHECKPOINTS.length}: {t.made.toLowerCase()}.
      </strong>{" "}
      {where} When you approve, {t.next}.
      <div class="row" style="margin-top:8px">
        <form method="post" action={`${at(run)}/continue`}>
          <button class="btn primary" type="submit" data-testid="btn-continue">
            Approve and continue
          </button>
        </form>
        <form method="post" action={`${at(run)}/continue`}>
          <input type="hidden" name="finish" value="1" />
          <button class="btn" type="submit" data-testid="btn-finish" title="Approve this step and make the rest of the episode without stopping again">
            Approve and finish without more stops
          </button>
        </form>
      </div>
    </div>
  );
}

/** What a story has, in a few words. */
function Has({ f }: { f?: Footage }) {
  if (!f) return <span class="muted">Not looked for yet</span>;
  const by = f.provider ? (
    <>
      {" "}
      by {f.credit} on{" "}
      {f.pageUrl ? (
        <a href={f.pageUrl} target="_blank" rel="noopener">
          {sourceName(f)}
        </a>
      ) : (
        sourceName(f)
      )}
    </>
  ) : null;
  return (
    <>
      {f.kind === "video" ? <>Video clip{by}{f.seconds ? `, ${Math.round(f.seconds)} s long` : ""}{f.cut ? ` (seconds ${Math.round(f.cut.from)} to ${Math.round(f.cut.to)} of the original)` : ""}</> : f.kind === "still" ? <>Photo{by}</> : <span class="muted">{f.note ?? "None"}</span>}
      {f.chosenBy ? <span class="muted"> (your choice)</span> : null}
      {f.term ? <span class="muted"> · searched for "{f.term}"</span> : null}
    </>
  );
}

/** Episode page: each story with the clip or photo it has, and a link to its options. Shown once the script is written. */
export function EpisodeClipChoices({ run }: { run: Run }) {
  if (!run.parts?.length) return null;
  const blocked = chooseBlocked(run);
  return (
    <section class="card" aria-labelledby="h-clip-choices" id="video-clips" data-testid="clip-choices">
      <h2 id="h-clip-choices">Video clips</h2>
      <p class="hint">
        {run.mode === "fallback"
          ? "This episode uses HeyGen's own background picture, so it shows no video clips. You can still see what the stock libraries find for a story."
          : blocked
          ? "See what the stock libraries find for a story. Looking costs nothing at HeyGen and changes nothing in this episode."
          : run.status === "review"
            ? "Open a story's options to swap its clip for another, a photo, or none. Only that story is composed again and the clips joined again; HeyGen is not asked for anything."
            : "Open a story's options to see what else the libraries find, and choose another clip, a photo, or none."}
      </p>
      <table class="list">
        <thead>
          <tr>
            <th scope="col">Story</th>
            <th scope="col">Has</th>
            <th scope="col">Options</th>
          </tr>
        </thead>
        <tbody>
          {run.parts.map((p, i) => {
            const f = run.footage?.find((x) => x.storyId === p.storyId);
            return (
              <tr data-testid="clip-choice">
                <td data-label="Story">
                  {i + 1}. {p.headline}
                </td>
                <td data-label="Has">
                  {f?.preview && f.kind !== "none" ? <img src={f.preview} alt="" loading="lazy" referrerpolicy="no-referrer" style="width:96px;aspect-ratio:16/9;object-fit:cover;border-radius:6px;vertical-align:middle;margin-right:8px" /> : null}
                  <Has f={f} />
                </td>
                <td data-label="Options">
                  <a href={`${at(run)}/clips/${i + 1}`} data-testid="clip-options-link">
                    See options
                  </a>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** One story's options: the search form, and every result with its preview. */
export function ClipOptionsPage({ run, o, error, msg, kind }: { run: Run; o?: ClipOptions; error?: string; msg?: string; kind?: string }) {
  const title = o ? `Video clip options: story ${o.n}` : "Video clip options";
  const used = (c: { pageUrl: string }) => Boolean(o?.current && o.current.kind !== "none" && o.current.pageUrl === c.pageUrl);
  return (
    <Page title={title} nav="dashboard">
      <p>
        <a href={`${at(run)}#video-clips`}>← {run.title || `Episode ${run.id}`}</a>
      </p>
      <div class="head">
        <div>
          <h1>{title}</h1>
          {o ? (
            <p class="sub">
              {run.showName ?? "AI Daily"} · {o.part.headline}
            </p>
          ) : null}
        </div>
      </div>
      <Flash msg={msg} kind={kind} />
      {error ? (
        <div class="notice err" role="alert" data-testid="error">
          {error}
        </div>
      ) : null}
      {o ? (
        <>
          <section class="card">
            <h2>The story</h2>
            <p data-testid="story-text">{o.part.text}</p>
            <p class="small">
              Has now: <Has f={o.current} />
            </p>
            <form method="get" action={`${at(run)}/clips/${o.n}`} class="row" style="align-items:flex-end">
              <div style="flex:1;min-width:220px">
                <label for="q">Search phrase</label>
                <input id="q" name="q" type="text" maxlength={100} value={o.term} data-testid="clip-term" />
              </div>
              <div>
                <label for="kind">Look for</label>
                <select id="kind" name="kind" style="width:auto">
                  <option value="video" selected={o.kind === "video"}>
                    Video clips
                  </option>
                  <option value="photo" selected={o.kind === "photo"}>
                    Photos
                  </option>
                </select>
              </div>
              <button class="btn" type="submit">
                Search
              </button>
            </form>
            <p class="hint">
              Searched: {o.libraries.map((l) => (l === "web" && o.webTerm ? `${SEARCHED[l]} for "${o.webTerm}"` : SEARCHED[l])).join(", then ") || "nothing"}.
              {o.webTerm && o.webTerm !== o.term ? ` The stock libraries were searched for "${o.term}"; type a phrase to search both for the same words.` : ""} Nothing here is sent to HeyGen. Each search asks the AI service once or twice to pick among the
              results, as an episode does.
            </p>
            {o.canChoose && run.status === "review" ? (
              <p class="notice small" data-testid="swap-note">
                Choosing here puts the video together again: this story is composed again and the clips are joined again, which takes a few minutes. The presenter clips are kept, so HeyGen is not
                asked for anything. The episode comes back to "Ready for review" when it is done.
              </p>
            ) : null}
            {o.whyNot ? (
              <p class="notice small" data-testid="choose-blocked">
                {o.whyNot}
              </p>
            ) : null}
          </section>
          {o.problems.length ? (
            <div class="notice warn" data-testid="clip-problems">
              {o.problems.map((p) => (
                <div>{p}.</div>
              ))}
            </div>
          ) : null}
          {o.candidates.length ? (
            <>
              {!o.pick ? (
                <p class="notice small" data-testid="no-pick">
                  The AI service found none of these fitting, so an episode would {o.kind === "video" ? "try a photo for this story, or show it" : "show this story"} the usual way.
                </p>
              ) : null}
              <div class="stills" data-testid="clip-candidates">
                {o.candidates.map((c) => {
                  const picked = o.pick?.provider === c.provider && o.pick.id === c.id;
                  return (
                    <figure style="margin:0" data-testid="clip-candidate">
                      {c.provider === "web" ? (
                        // A web video's address is its page, so the preview picture leads there.
                        <a href={c.pageUrl} target="_blank" rel="noopener" title="Watch it on its site">
                          {c.preview ? <img class="still" src={c.preview} alt="" loading="lazy" referrerpolicy="no-referrer" style="aspect-ratio:16/9;object-fit:contain" /> : "Watch it on its site"}
                        </a>
                      ) : c.kind === "video" ? (
                        <video controls muted playsinline preload="none" poster={c.preview} src={c.url} />
                      ) : (
                        <img class="still" src={c.preview ?? c.url} alt="" loading="lazy" referrerpolicy="no-referrer" />
                      )}
                      <figcaption class="small">
                        {picked ? (
                          <span class="badge b-ok" data-testid="app-pick">
                            The app's pick
                          </span>
                        ) : null}{" "}
                        {used(c) ? (
                          <span class="badge b-info" data-testid="in-use">
                            In use
                          </span>
                        ) : null}
                        <br />
                        {c.title ? (
                          <>
                            <strong>{c.title}</strong>
                            <br />
                          </>
                        ) : null}
                        {c.seconds ? `${Math.round(c.seconds)} s · ` : ""}
                        {c.width && c.height ? `${c.width}×${c.height} · ` : ""}by {c.credit} on{" "}
                        <a href={c.pageUrl} target="_blank" rel="noopener">
                          {sourceName(c)}
                        </a>
                        {c.provider === "web" ? (
                          <span class="muted" data-testid="web-note">
                            {" "}
                            · {c.license ? `licence: ${c.license}` : "no licence stated"}
                            {c.seconds && c.seconds > 16 ? " · the best 15 seconds are cut out when used" : ""}
                          </span>
                        ) : null}
                        {o.canChoose ? (
                          <form method="post" action={`${at(run)}/clips/${o.n}`} style="margin-top:6px">
                            <input type="hidden" name="provider" value={c.provider} />
                            <input type="hidden" name="clip" value={c.id} />
                            <input type="hidden" name="kind" value={c.kind} />
                            <input type="hidden" name="term" value={c.provider === "web" ? (o.webTerm ?? o.term) : o.term} />
                            <button class="btn" type="submit" data-testid="use-clip">
                              Use this {c.kind === "video" ? "clip" : "photo"}
                            </button>
                          </form>
                        ) : null}
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            </>
          ) : (
            <p class="notice" data-testid="no-candidates">
              Nothing was found for "{o.term}". Try a shorter or more general phrase: what could be filmed, not the news itself.
            </p>
          )}
          {o.canChoose && o.current && o.current.kind !== "none" ? (
            <form method="post" action={`${at(run)}/clips/${o.n}`} style="margin-top:16px">
              <input type="hidden" name="none" value="1" />
              <button class="btn danger" type="submit" data-testid="use-none">
                Use no clip or photo for this story
              </button>
            </form>
          ) : null}
        </>
      ) : null}
    </Page>
  );
}
