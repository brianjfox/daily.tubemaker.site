// The "Video look" parts of the dashboard: sign-on and sign-off, the background, Check framing, and
// the episode page's list of scenes with their graphics and camera settings.
import { raw } from "hono/html";
import { sourceName } from "../pipeline/footage";
import type { Choice } from "../services/types";
import { DEFAULT_SIGN_OFF, DEFAULT_SIGN_ON, MESSAGE_MAX, type Footage, type Run, type Settings } from "../types";
import { PRESETS, type PresetName } from "../video/presets";
import { Flash, Page } from "./layout";

function MessageBox({ name, label, value, def }: { name: "signOn" | "signOff"; label: string; value: string; def: string }) {
  return (
    <>
      <label for={name}>{label}</label>
      <textarea id={name} name={name} maxlength={MESSAGE_MAX} style="min-height:80px" data-count={`${name}-count`} data-testid={`${name}-input`}>
        {value}
      </textarea>
      <div class="row" style="justify-content:space-between">
        <button class="btn" type="submit" formaction={`/settings/reset-message/${name}`} formnovalidate data-testid={`reset-${name}`}>
          Reset to default
        </button>
        <span class="count" id={`${name}-count`} aria-live="polite">
          {value.length} / {MESSAGE_MAX} characters
        </span>
      </div>
      <p class="hint">Default: “{def}”</p>
    </>
  );
}

/** Inside the main settings form: the two messages and the presenter's angled look. */
export function VideoLookFields({ s }: { s: Settings }) {
  return (
    <section class="card" aria-labelledby="h-look">
      <h2 id="h-look">Video look: opening and closing</h2>
      <p class="hint">Spoken word for word at the start and end of every video. The script never adds its own greeting or goodbye.</p>
      <MessageBox name="signOn" label="Sign-on message" value={s.signOn} def={DEFAULT_SIGN_ON} />
      <MessageBox name="signOff" label="Sign-off message" value={s.signOff} def={DEFAULT_SIGN_OFF} />
      <p class="hint">These are the global messages: every show uses them unless it has its own, set on the show's page.</p>
      {raw(`<script>
document.querySelectorAll("textarea[data-count]").forEach(function (t) {
  var out = document.getElementById(t.getAttribute("data-count"));
  t.addEventListener("input", function () { out.textContent = t.value.length + " / ${MESSAGE_MAX} characters"; });
});
</script>`)}
    </section>
  );
}

/** The presenter's angled look picker, used on a show's page. */
export function AngledLookField({ s, avatars }: { s: { angledAvatarId: string }; avatars?: Choice[] }) {
  return (
    <>
      <label for="angledAvatarId">Presenter's angled look (optional)</label>
      {avatars?.length ? (
        <select id="angledAvatarId" name="angledAvatarId">
          <option value="">None: straight-on throughout</option>
          {s.angledAvatarId && !avatars.some((a) => a.id === s.angledAvatarId) ? (
            <option value={s.angledAvatarId} selected>
              {s.angledAvatarId} (current)
            </option>
          ) : null}
          {avatars.map((o) => (
            <option value={o.id} selected={o.id === s.angledAvatarId}>
              {o.name}
              {o.detail ? ` (${o.detail})` : ""}
            </option>
          ))}
        </select>
      ) : (
        <input id="angledAvatarId" name="angledAvatarId" type="text" value={s.angledAvatarId} />
      )}
      <p class="hint">
        A second look of the same presenter, turned slightly away from the camera, used while each story is told. Before every story the presenter
        faces the camera for its first sentence. With no angled look, the presenter faces the camera throughout.
      </p>
    </>
  );
}

/** Outside the main form: the background with its preview, upload, web link, Reset and Check framing. */
export function BackgroundSection({ s, stamp }: { s: Settings; stamp: string }) {
  const bg = s.background;
  const what =
    bg.kind === "default"
      ? "The built-in placeholder room. Upload your own photo of the room to replace it."
      : bg.kind === "upload"
        ? `Your uploaded picture${bg.name ? ` (${bg.name})` : ""}.`
        : `A saved copy of the picture at ${bg.url ?? "a web link"}.`;
  return (
    <section class="card" aria-labelledby="h-bg">
      <h2 id="h-bg">Video look: background</h2>
      <div class="grid">
        <div>
          <img class="still" src={`/api/background/preview.png?v=${stamp}`} alt="The background as it appears in the video" width="960" height="540" data-testid="bg-preview" />
          <p class="hint" data-testid="bg-kind">{what}</p>
        </div>
        <div>
          <form method="post" action="/settings/background" enctype="multipart/form-data">
            <label for="bgfile">Upload a picture</label>
            <input id="bgfile" name="file" type="file" accept="image/png,image/jpeg" required />
            <p class="hint">PNG or JPG, at most 10 MB, at least 1280 by 720 pixels. It is cut to widescreen around its middle.</p>
            <button class="btn primary" type="submit" style="margin-top:8px">
              Upload background
            </button>
          </form>
          <form method="post" action="/settings/background/link">
            <label for="bglink">Or use a picture from a web link</label>
            <input id="bglink" name="url" type="text" inputmode="url" placeholder="https://…" required />
            <p class="hint">The app keeps its own copy, so the video still works if the link later disappears.</p>
            <button class="btn" type="submit" style="margin-top:8px">
              Use this link
            </button>
          </form>
          <div class="row" style="margin-top:16px">
            {bg.kind !== "default" ? (
              <form method="post" action="/settings/background/reset">
                <button class="btn" type="submit" data-testid="bg-reset">
                  Reset to default
                </button>
              </form>
            ) : null}
            <a class="btn" href="/settings/framing" data-testid="check-framing">
              Check framing
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

export function FramingPage(p: { preview?: string; previewNote?: string; stamp: string; msg?: string; kind?: string; base?: string; back?: { href: string; label: string }; title?: string }) {
  const base = p.base ?? "/api/framing";
  const back = p.back ?? { href: "/settings", label: "Settings" };
  return (
    <Page title="Check framing" nav={p.back ? "dashboard" : "settings"}>
      <p>
        <a href={back.href}>← {back.label}</a>
      </p>
      <div class="head">
        <div>
          <h1>{p.title ?? "Check framing"}</h1>
          <p class="sub">Each camera setting as a still, before any video is paid for.</p>
        </div>
      </div>
      <Flash msg={p.msg} kind={p.kind} />
      <p>
        HeyGen places the presenter itself and keeps them at their own size, so the presenter is never enlarged and their whole head stays in the
        picture. Camera changes frame the room closer or wider behind them. The dashed box marks where a centred presenter's head is; the story
        graphic must stay clear of it.
      </p>
      {p.preview ? (
        <p class="hint">Your presenter's HeyGen preview picture is laid over each still, faded, to show where they stand.</p>
      ) : (
        <p class="notice warn small">{p.previewNote ?? "No presenter preview picture is available, so an outline stands in for the presenter."}</p>
      )}
      <div class="stills">
        {(Object.keys(PRESETS) as PresetName[]).map((name) => (
          <figure style="margin:0" data-testid={`framing-${name}`}>
            <div class="frame">
              <img class="still" src={`${base}/${name}.png?v=${p.stamp}`} alt={`${PRESETS[name].label} camera setting`} width="960" height="540" />
              {p.preview ? <img class="overlay" src={p.preview} alt="" /> : null}
            </div>
            <figcaption>
              <strong>{PRESETS[name].label}</strong> <span class="muted small">(room zoom {PRESETS[name].zoom.toFixed(2)}×)</span>
            </figcaption>
          </figure>
        ))}
      </div>
    </Page>
  );
}

const GRAPHIC_LABEL = { chart: "Stock chart", card: "Headline card", photo: "Stock photo", none: "Background only" } as const;

/** Episode page: each story's picture, graphic, camera setting and any warning (FR-35). */
const secs = (n: number) => `${Math.round(n)}s`;

/** What stock video or photo a story got, where it came from, and when it shows; or why it got none. */
function FootageLine({ f }: { f?: Footage }) {
  if (!f || (f.kind === "none" && !f.note)) return null;
  const source =
    f.provider && f.pageUrl ? (
      <>
        {" "}
        by {f.credit} on{" "}
        <a href={f.pageUrl} target="_blank" rel="noopener">
          {sourceName(f)}
        </a>
      </>
    ) : null;
  return (
    <>
      <br />
      <span data-testid="story-footage">
        {f.kind === "video" ? (
          <>
            Video clip{source}
            {f.cut ? ` (seconds ${secs(f.cut.from)} to ${secs(f.cut.to)} of the original)` : ""}
            {f.from !== undefined && f.to !== undefined ? `, shown from ${secs(f.from)} to ${secs(f.to)} of the story` : f.note ? `. ${f.note}` : ", placed when the story is composed"}
          </>
        ) : f.kind === "still" ? (
          <>Photo{source}</>
        ) : (
          <span class="muted">{f.note}</span>
        )}
        {f.term ? <span class="muted"> (searched for "{f.term}")</span> : null}
      </span>
    </>
  );
}

export function EpisodeScenes({ run }: { run: Run }) {
  if (!run.pictures?.length || !run.scenes) return null;
  const stories = run.pictures.filter((p) => p.storyId);
  return (
    <section class="card" aria-labelledby="h-scenes">
      <h2 id="h-scenes">Scenes and graphics</h2>
      <p class="small" data-testid="look-used">
        Presenter during stories:{" "}
        {run.lookUsed === "angled" ? "angled look, facing the camera for each story's first sentence" : "straight-on fallback (no angled look set)"}.{" "}
        {run.scenes.length} scenes: sign-on, a lead-in and the story for each of {stories.length} stories, then sign-off.
      </p>
      {run.warnings?.length ? (
        <div class="notice warn small" data-testid="graphic-warnings">
          {run.warnings.map((w) => (
            <div>{w}</div>
          ))}
        </div>
      ) : null}
      <div class="stills">
        {stories.map((pic, i) => {
          const part = run.parts?.find((p) => p.storyId === pic.storyId);
          const preset = PRESETS[pic.preset as PresetName];
          return (
            <figure style="margin:0" data-testid="scene-graphic">
              {pic.imageId ? (
                <img class="still" src={`/api/media/${pic.imageId}`} alt={`Story ${i + 1} picture`} width="960" height="540" loading="lazy" />
              ) : (
                <p class="muted small" data-testid="picture-state">
                  {pic.error ? `Not made yet: ${pic.error}` : pic.startedAt ? `Being made (try ${pic.attempts ?? 1})…` : "Picture not made yet, or no longer kept."}
                </p>
              )}
              <figcaption class="small">
                <strong>
                  {i + 1}. {part?.headline ?? ""}
                </strong>
                <br />
                Camera: {preset?.label ?? pic.preset} · Graphic: {pic.graphic ? GRAPHIC_LABEL[pic.graphic] : "not made yet"}
                {pic.graphic === "chart" && pic.ticker ? ` (${pic.ticker})` : ""}
                <FootageLine f={run.footage?.find((x) => x.storyId === pic.storyId)} />
              </figcaption>
            </figure>
          );
        })}
      </div>
    </section>
  );
}
