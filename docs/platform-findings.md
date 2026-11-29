# Platform findings: HeyGen and YouTube (phase 1)

Checked against the official HeyGen developer docs and Google's YouTube Data API docs in November 2026. No test calls were made, because no HeyGen or Google keys were supplied yet; the "Test" buttons on the Settings page make those checks once keys are entered.

## Verdict on the 1 to 5 minute target

**No blocker.** HeyGen's API allows up to 30 minutes per video, and YouTube accepts videos of any length up to 15 minutes from a channel that has not verified its phone number. One limit shapes the design: HeyGen accepts at most **5,000 characters of script per video**. At about 150 words a minute, 5 minutes is about 750 words, which is roughly 4,300 to 4,700 characters. The app therefore caps every script at 4,800 characters as well as at a word count, so a script near 5 minutes is shortened rather than rejected. In practice the longest videos will be about 4.5 to 5 minutes.

## HeyGen

| Question | What the docs say | How the build handles it |
| --- | --- | --- |
| Plan needed | The API is now pay-as-you-go: buy API credits in US dollars, no subscription needed. Free monthly API credits ended in February 2026. The 1-minute cap of HeyGen's free *app* plan does not apply to API credits. | The owner buys API credits. The app needs only the API key. |
| Video length cap | 30 minutes per scene; a plain avatar video is one scene. | Far above 5 minutes; no change. |
| Script length cap | 5,000 characters per script. | Scripts are capped at 4,800 characters and rewritten if longer (see above). |
| Price | Charged per second of video made, by avatar engine. Examples: Avatar III about $0.60 to $0.99 a minute, Avatar IV $2.31 to $4.83 a minute, Avatar V $7.20 a minute. Avatar IV is the default engine. HeyGen does not return the price of a single video through the API. | The owner picks the engine and enters its price per minute in Settings; the dashboard shows an **estimated** cost per episode from the video's real length, and a monthly video limit stops runs when reached. A 3-minute daily video costs roughly $2 to $15 a day depending on the engine. |
| Avatar and voice choice | `GET /v3/avatars/looks` lists avatars (a look's id is the avatar id); `GET /v3/models/audio/voices?type=public&language=en` lists voices; `language` must be a code such as `en`, not a name like "English". | Settings shows pickers filled from these lists, with a text box fallback. |
| Creating a video | `POST /v3/videos` with type "avatar", avatar id, voice id, script, 16:9. Supports an `Idempotency-Key` header that replays the original answer for 24 hours. | The app sends a key made from the episode, so a retry cannot start a second paid video. |
| Progress | `GET /v3/videos/{id}` returns status pending, processing, completed or failed, plus the video link and its real **duration in seconds**. | The app checks every 30 seconds, records each state, and checks the real length (1 to 5 minutes) before posting. |
| Limits | 10 videos at once; status checks up to 500 a minute; busy answers return 429 with a wait time. | One video a day; temporary errors are retried at least 3 times with waits. |
| Older API | v1 and v2 endpoints were retired on 31 October 2026. | Only v3 is used. |
| HeyGen posting to YouTube | The API has no YouTube posting; it can only push files to cloud storage. | The app posts to YouTube itself, which also gives full control of title, description and labels. |
| Speaking pace | Not published per voice. | 150 words a minute until real videos show the voice's pace; the pace is a setting, and the real-length check is the final guard. |

## YouTube

| Question | What the docs say | How the build handles it |
| --- | --- | --- |
| Forced private for unreviewed apps | **No longer.** Google reversed the 2020 rule: uploads from unverified projects are not restricted to private. | Posts as public by default; privacy is a setting. |
| Daily upload limit | Uploads have their own bucket: 100 uploads a day by default, 1 unit each (changed in 2025 and 2026). | One upload a day fits easily. |
| AI-content label | `status.containsSyntheticMedia` on upload marks realistic altered or synthetic content. | Always set to true, and the description also says the video is AI generated. |
| Permission needed | Sign-in permission "youtube.upload" through Google sign-in, with offline access so the app can post unattended. | "Connect YouTube" on Settings. |
| Permission expiry | A Google sign-in setup left in "Testing" mode gives permissions that expire after 7 days. | The setup guide tells the owner to switch the sign-in setup to "In production" (an "unverified app" warning on the owner's own sign-in is expected and harmless). If permission expires anyway, the dashboard shows "Reconnect YouTube" and the waiting post resumes after reconnecting. |
| Length | 15 minutes for channels without phone verification. | Above 5 minutes; no change. |

## Sources
- HeyGen API pricing: help.heygen.com/en/articles/10060327-heygen-api-pricing-explained
- HeyGen usage limits: developers.heygen.com/docs/usage-limits
- HeyGen create video, get video, list avatar looks, list voices: developers.heygen.com/reference
- HeyGen endpoint versions: developers.heygen.com/endpoint-version-comparison
- YouTube videos.insert, Quota Calculator, Revision History, Quota and Compliance Audits: developers.google.com/youtube/data

# Part 2: the newscast look (multi-scene video, camera settings, graphics)

Checked against HeyGen's current developer documentation (Create Video reference, "HeyGen Studio" guide, Assets, Avatar Looks) in November 2026. No real render has been made yet: no HeyGen key was available while building. `scripts/test-render.ts` makes the one real three-scene test video once a key is supplied (see the end of this part).

## What HeyGen can do, and what the app does with it

| Question | What the docs say | Kept, approximated or dropped |
| --- | --- | --- |
| (a) Several scenes in one video | Yes, through the same `POST /v3/videos` the app already uses, with `"type": "studio"`: an ordered list of **1 to 50 scenes**, joined by HeyGen into one MP4, all or nothing, one video id. Each scene up to 30 minutes. | **Kept.** One request per episode: sign-on, then a lead-in and the story for each story, then sign-off. 50 scenes allow up to 24 stories; the length budget keeps it near 6. Making each story a separate video and joining them afterwards is not needed: HeyGen joins the scenes itself, and Cloudflare has no video editing. |
| (b) Each scene its own background picture | Yes. An avatar scene takes `background: {type: "image", source: {asset_id \| url}}`, scaled to cover the frame. Pictures are uploaded once with `POST /v3/assets` (PNG or JPEG up to 32 MB); an asset id never expires. **The picture only shows if the presenter is cut out of their own backdrop** (`remove_background: true`), which works for photo avatars and for video avatars trained with background removal; others are refused with a 400. | **Kept**, with the condition: the app uploads each scene picture once and sends `remove_background: true`. If HeyGen refuses the cut-out, the run fails with a plain message asking for a photo avatar or a look trained with background removal (no silent video without graphics). |
| (c) Presenter size and position per scene | **Not available.** Studio scenes take no size, position or crop for the presenter ("the server owns layout"); the request schema refuses extra fields. The single-scene video has only `fit` (cover/contain), not per scene. | **Approximated:** camera changes are made by framing the room behind the presenter wider or closer (three settings: wide 1.0x, medium 1.12x, close up to 1.25x, never past the zoom the background's real pixels allow). The presenter stays at HeyGen's own framing in every scene, so **the whole head is always in frame**: nothing ever enlarges the presenter. A real "push in" on the presenter is dropped. |
| (d) Angled look | Each avatar has several "looks" (outfits, poses), each with its own id, and each scene takes its own `avatar_id`, so a scene can switch look. Whether a turned or angled look exists depends on the avatar; the API does not label looks as angled. | **Kept as an option:** Settings has "Presenter's angled look" (a second look of the same presenter). With it, stories use the angled look and each lead-in the straight-on look. Without it (the default), the lead-in is a straight-on scene: the presenter speaks the story's first sentence to the camera, then carries on; the episode page says "straight-on fallback". |
| (e) Length cap and cost | 30 minutes per scene; 1080p on paid API use; billed per second of video by engine, as before (Avatar IV about $2.31 to $4.83 a minute). Uploading pictures is free. | No change: videos stay 1 to 5 minutes; the dashboard's cost estimate is unchanged. |
| (f) YouTube | As in part 1. | No change. |
| Check framing | `GET /v3/avatars/looks/{id}` gives each look's `preview_image_url`. | **Kept:** Check framing shows each camera setting as a still with the presenter's preview picture laid over it, and an outline where the head goes. |

## Pictures inside the worker

- Scene pictures are drawn as SVG and turned into 1920 by 1080 PNGs inside the worker by a small renderer in plain JavaScript (`src/video/raster`; JPG photos are read with jpeg-js), with one bundled font (Roboto Bold, Apache 2.0). It replaced resvg (WebAssembly), whose separate .wasm module stopped the published worker from starting on Cloudflare. No browser service, no ffmpeg, no paid service.
- Measured in workerd (Cloudflare's runtime) by `test/workerd.test.ts`: a scene picture on the built-in room takes about 0.2 to 0.4 seconds, the first one included. A photo background takes longer to decode. The picture step works for at most 12 seconds per tick and saves each picture as it is made, so even 13 pictures finish in one or two ticks, far inside the 5 minutes.
- This needs **Cloudflare's Workers Paid plan** (about $5 a month): the free plan allows 10 ms of processing per request, and one picture needs far more.
- One picture is made per story (its lead-in and story scenes share it) plus one for sign-on and sign-off. Pictures are stored in D1 in pieces and removed after 45 days.

## Stock charts

- Alpha Vantage's free key: 25 requests a day. The app makes one request per chart, at most 4 charts per video and 20 requests a day, and counts them; past that, or when the service does not know the ticker, or is down, the story gets its headline card and a warning is recorded.
- The writing service marks a ticker only for stories about a listed company's finances that name the company; the price service must know the ticker before a chart is drawn.

## The real test render (still to do)

`scripts/test-render.ts` renders one three-scene video (wide, medium and close settings, the current room, a sample headline card) with the owner's key: `HEYGEN_API_KEY=... HEYGEN_AVATAR_ID=... bun scripts/test-render.ts`. It prints the video link when done. Watch it for: the room and card showing behind the presenter (confirms (b)), the head fully in frame in all three scenes, and the angled look if `HEYGEN_ANGLED_AVATAR_ID` is given (confirms (d)). If HeyGen refuses the cut-out, pick a photo avatar or a look trained with background removal.

Sources: developers.heygen.com/studio-videos, developers.heygen.com/reference/create-video, developers.heygen.com/docs/upload-assets, developers.heygen.com/assets, developers.heygen.com/reference/get-avatar-look, www.alphavantage.co/documentation.

# Part 3: shows, and the two-avatar check

Checked against HeyGen's current documentation (List Avatar Looks, Avatar Looks guide, List Voices) in November 2026. No real HeyGen key was available while building, so **no real render was made**; what follows is from the documentation and the stand-in tests. HeyGen remains the only video service; nothing paid is added.

| Question (per avatar) | What the docs say | What the app does |
| --- | --- | --- |
| Can the account's avatars be listed? | `GET /v3/avatars/looks` (own looks with `ownership=private`, HeyGen's with `public`) returns each look's `id`, `name`, `avatar_type` (`studio_avatar`, `digital_twin` or `photo_avatar`), `preview_image_url`, `default_voice_id` and `supported_api_engines`. | The show editor lists every look with its picture and type, and remembers the chosen look's type and picture for the Shows page. |
| Which voice pairs with which avatar? | `default_voice_id` on the look, when HeyGen has one. Any voice can still be sent with any look. Voices come from `GET /v3/models/audio/voices`, with a sample address where HeyGen gives one. | Choosing a look picks its paired voice when no voice is chosen yet (and marks it "suggested"); any other voice can be picked, filtered to the show's language (English), with a play button for the sample. |
| Engines | A look only accepts the engines in its `supported_api_engines`; any other is refused with `invalid_parameter`. | Saving a show whose engine the chosen look does not list is refused with a plain message naming the engines it does take. |
| Can it be framed with the room and graphics? | The scene background only shows when the presenter is cut out (`remove_background: true`). `photo_avatar` looks can be cut out; `digital_twin` looks support it "by default on new twins"; `studio_avatar` looks have "fixed poses and backgrounds" and may be refused. | Unchanged from part 2: the presenter is never resized (HeyGen offers no per-scene size or position), so the whole head stays in frame for every avatar type; camera changes frame the room only. If HeyGen refuses the cut-out, the run fails with a plain message asking for a photo avatar or a look trained with background removal. Check framing on each show's page shows every camera setting with that show's background and look picture. |
| Several shows | Each show sends its own look, voice and engine in its own request. YouTube's daily upload allowance (part 1: 100 uploads a day by default) is shared by all shows on the one channel, which is far more than 20 shows need. | Each run keeps a copy of its show's settings; the Shows page shows the most minutes a day all switched-on shows can make. |

## What remains for hand testing (needs the owner's HeyGen key)

1. Run `HEYGEN_API_KEY=... bun scripts/test-render.ts list` (free) and pick two looks of **different types**, ideally a `photo_avatar` and a `digital_twin` (or a `studio_avatar`, to see whether it is refused).
2. Run `HEYGEN_API_KEY=... HEYGEN_AVATAR_ID=<first> HEYGEN_SECOND_AVATAR_ID=<second> bun scripts/test-render.ts`. It makes one three-scene video per avatar (about 30 seconds each, roughly $1 to $3 in total) with each look's paired voice.
3. For each video, note: was it refused; does the room and card show behind the presenter; is the whole head in frame in all three scenes; does the paired voice fit. Write the result here.
4. In the dashboard, choose each look on a show's page, open Check framing, and press Preview script, then Run now with preview on, and watch the result before approving.

# Part 4: the server version (DigitalOcean droplet, compositing with ffmpeg)

Written while building the server version, November 2026. **No real HeyGen render, droplet timing, certificate or Cloudflare import was run yet**: no keys, droplet or domain were available while building. What was checked, and what you still need to run with your own keys, is below.

## Checked against the documentation

| Question | What the docs say | What the app does |
| --- | --- | --- |
| See-through presenter | `POST /v3/videos` with `output_format: "webm"` returns a WebM with a real alpha channel and removes the backdrop by itself. It needs an avatar "trained with matting" (the default for recently made digital twins, studio avatars and photo avatars); otherwise HeyGen answers "This video avatar does not support webm output". It works with Avatar III, IV, V and Avatar 6. | Tried first for every avatar. |
| Presenter on green | A solid `background: {type: "color", value: "#00B140"}` with `remove_background: true`, MP4 output. Background removal also needs matting for video avatars. | Used when see-through is refused; the app removes the green itself (ffmpeg `chromakey` plus `despill`). |
| Neither works | — | The avatar is marked "HeyGen's own background" (the earlier multi-scene method with the room picture, no presenter placement), with a note on the episode and on the show page. The owner can also set the mode by hand on the show page. |
| Requests per video | One per sign-on, story and sign-off: about 6 to 9 per episode. HeyGen allows 10 videos rendering at once and answers 429 with a wait time when busy. | Requests are sent one after another and retried on 429; sign-on and sign-off clips are reused while unchanged, so a normal day asks for the stories only. |

## Measured on the build machine (2 CPU, arm64), not on the droplet

With a made-up presenter (not a real HeyGen clip), ffmpeg 6.0:

| Test | Result |
| --- | --- |
| A 3 min 22 s episode at 720p (6 clips, see-through presenter, graphics, lower thirds, ticker) | Put together in about 1.5 minutes. |
| 30 seconds at 1080p, then the join with ticker | 0.4 minutes, peak memory about 320 MB (about 4 minutes for 5 minutes of video by that rate). |
| Ticker across cuts | Moves exactly 4 pixels every frame, across every cut (checked frame by frame). Odd steps judder because ffmpeg places pictures on even pixels, so the step is always even. |
| Green removal on a soft-edged made-up presenter | No key-green pixels left at the default settings (similarity 0.14, blend 0.08, despill 0.6). Real hair and glasses need the key grid below. |

A real HeyGen 1080p clip is heavier to read than the made-up one, so time it on the droplet.

## Still to do with your keys, on the droplet (phase 1)

Run these on the droplet (see the README, "Phase 1 test renders") and fill in the table. They cost a few seconds of HeyGen credit per clip.

| Check | Command | Result (fill in) |
| --- | --- | --- |
| Which of your avatar types work see-through, on green, or neither | `bun run proof:avatars <look id> <look id>` | |
| Green removal quality per avatar type (hair, glasses, edges) and the chosen settings | `bun run proof:key-grid proof-output/presenter-<id>-green.mp4` | |
| 5-minute render time and peak memory at 1080p and 720p (rule: 1080p only under 30 minutes and about 3 GB) | `bun run proof:render-time proof-output/presenter-<id>-transparent.webm` | |
| Ticker smoothness over 5 minutes | `bun run proof:ticker 5`, then watch `proof-output/ticker-test.mp4` | |
| HeyGen requests per day and cost per minute on your plan | HeyGen's billing page after the tests | |
| YouTube return address on your domain works | Connect YouTube on Settings after adding `https://<domain>/api/youtube/callback` in Google | |
| Certificate and renewal | `https://<domain>` opens; `http://` goes to `https://`; Caddy logs show the certificate | |
| Droplet and Space prices match ($24 and about $5 a month) | DigitalOcean control panel | |
| The read-only Cloudflare token can run the import | Server page, Count only | |

If an avatar type keys poorly, set that avatar to "HeyGen's own background" on the show page, or try another look. If 1080p is too slow, choose 720p in Settings (or the next droplet size, about $48 a month).
