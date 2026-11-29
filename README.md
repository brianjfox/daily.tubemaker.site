# Daily AI News

Once a day this app gathers the last 24 hours of news for each of your shows, writes a 1 to 5 minute newscaster script, and posts a newscast video to YouTube with every source linked and the AI label set. It runs as one always-on program on your own DigitalOcean server (a "droplet"), with its own database, scheduler and video tools.

**How a video is made.** HeyGen films only the presenter: one short clip for the sign-on, one per story and one for the sign-off, either see-through or on plain green, depending on what the avatar allows. The server then puts the video together with ffmpeg (free video software): your room picture behind the presenter, the presenter placed so the whole head is always in view, the camera framing wider or closer on some stories, a graphic in the upper-left corner (a stock chart when a story is about a listed company's finances, otherwise a headline card), the story's headline in a lower third for its first seconds, and along the bottom a smoothly scrolling ticker of the day's headlines mixed with dated stock prices (default NVDA, MSFT, GOOG, AAPL, AMZN, META, TSLA; editable per show, up to 12, prices fetched once a day per stock, always with "Not investment advice"). Each clip is composed on its own, so one that fails is retried alone; the clips are then joined and the ticker is laid across the whole video in one pass, so it never jumps at a cut. Sign-on and sign-off clips are reused on later days while their words, avatar and voice are unchanged, saving HeyGen minutes. An avatar HeyGen cannot film see-through or on green falls back to HeyGen's own background picture (the earlier method), with a note on the episode and the show page. Videos are 1080p or 720p (Settings). The episode page shows each clip's progress.

A password-protected dashboard shows each episode, its script, sources, clips and history, with Run now, Retry, Start over, Approve, Reject and Delete; the **Server** page holds go-live, the import from the old app, disk space, clean-up and backups.

**Shows.** The app can make several daily videos, each a "show" with its own name, subject prompt, news sources, presenter (avatar, look, voice, engine), sign-on and sign-off, background, YouTube visibility, optional run time and stock-chart switch, all on the **Shows** page (up to 20). The update that added shows turns the earlier setup into one show, **AI Daily**, with the same prompt, sources, avatar, voice and visibility; past episodes are labelled with it. A show's subject prompt fills the first part of its **full instructions to the writing service**, which every show starts with (the subject prompt followed by the app's rules: 1 to 5 minutes, only facts from the gathered stories, the sign-on and sign-off word for word, a headline per story, outlets named). The whole text can be edited per show on its page, with {placeholders} for each episode's values and **Reset to default**; the app refuses a text whose answer it could not read (for example one that drops the --- line between stories) and warns about anything else left out (docs/writing-prompt.md). Whatever the text says, the app itself adds the sign-on and sign-off, checks the length and asks for up to three rewrites, strips markdown and --- lines before HeyGen, adds the AI label and every source link to the YouTube description, and adds the news last inside its markers as material, never as instructions. The update that added this only adds an empty template column to the shows table (migrations/0004), so existing shows keep sending exactly what they sent before. **Preview script** on a show's page writes a script from the page's current values without making a video or posting (free apart from the writing service). Each run keeps a copy of its show's settings, so later edits never change it, its Retry, or old episodes.

**Posting from the menu.** Right-click an episode in the list (or the title on its page) and choose **Post video** to post its finished video to YouTube. This works for an episode that is ready for review, one you rejected, and one that failed after its video was made (for example while posting). The item is greyed out, with the reason as its tooltip, when the video is already on YouTube or is not finished being made. While the schedule is off it asks first, as Approve does.

**Deleting an episode.** Right-click an episode in the list (or the title on its page), or press **Delete** on its page (for phones), and confirm. Its script, sources, pictures and history leave the app; a video already on YouTube is not touched (the confirmation says so). An episode still being made cannot be deleted until it finishes or fails. The app remembers that the day was deleted, so the daily schedule does not make a new episode for that show and day by itself (press Run now for one), and a deleted episode's video still counts toward the month's video limit and cost.


**Go live.** A new server posts nothing until you press **Go live** on the Server page: until then the schedule starts nothing and Run now stops at "Ready for review" (Approve then asks first, since the old app may post the same show that day). A banner "Schedule is off: not posting" shows on every page until then.

**Moving from the old Cloudflare app.** The Server page's **Import from the old app** reads the old app's database through Cloudflare's web interface with a read-only token, so the old app is never changed or switched off. It copies shows, prompts and prompt history, previews, episodes with scripts and run records, settings and pictures, keeping the old ids, so running it again updates rather than duplicates. **Count only** shows old against new counts without copying. Your saved keys move when you enter the old app's secret key (its `SECRET_KEY`) once; it is never shown or kept. If you no longer have it, re-enter your keys once in Settings. Episodes the old app already posted count as that show's episode for the day, so the new server never posts the same show and day again.

To make the read-only token: in the Cloudflare dashboard open My Profile > API Tokens > Create Token > Create Custom Token, give it the permission **Account > D1 > Read** for your account, and create it. The account id is shown on the Workers & Pages overview page; the database id under Storage & Databases > D1 > daily-ai-news. The old app's secret key is the `SECRET_KEY` you set when publishing it (Cloudflare never shows a saved secret again, so it must come from your own notes).

What HeyGen, YouTube and the server allow, and the test renders to run with your own keys, are in `docs/platform-findings.md`.

## Try it for free

Run `bun install` then `bun run dev`, open the address it prints and sign in with the password `password`. Without a dashboard password set, the app runs in trial mode: news, writing, HeyGen and YouTube are stand-ins, nothing is posted and nothing is charged. With ffmpeg installed, add `MEDIA=real` to put real (made-up) videos together; without it, a stand-in takes ffmpeg's place.

## Set it up for real

1. **HeyGen:** sign in at heygen.com, buy API credits (pay as you go), and copy your API key. The presenter is placed over your room only if HeyGen can film it see-through or on green: most recent avatars can ("trained with matting"). Run the phase 1 test renders (`docs/platform-findings.md`, part 4) to see which of your avatars work.
2. **AI writing service:** an Anthropic API key from console.anthropic.com.
3. **Google / YouTube:**
   1. At console.cloud.google.com, create a project and turn on "YouTube Data API v3".
   2. Under "OAuth consent screen", choose External, add the scope `youtube.upload`, and press **Publish app** so it is "In production" (in "Testing" the permission ends every 7 days).
   3. Under "Credentials", create an "OAuth client ID" of type Web application with this return address: `https://<your domain>/api/youtube/callback`. Copy the client ID and secret. If you used the old Cloudflare app, add this new address to the same client (keep the old one until you switch the old app off).
4. **Stock prices (free):** a key from alphavantage.co (25 requests a day; the app uses at most 20, one per stock per day, shared by all shows).
5. **Email alerts (optional):** an SMTP login, written as `smtps://user:password@smtp.example.com:465`.
6. **The server:** see "How this runs in production" below.
7. Open the dashboard, enter the keys in **Settings** (or import them from the old app), **Connect YouTube**, press each **Test** button, set up each show on **Shows** (avatar, voice, ticker stocks; press **Check framing**, then "Framing looks right" to allow the closer camera settings), run one episode with Run now, and press **Go live** on the Server page when you are happy.

## How this runs in production

One program, started from this folder, that answers on the port in `PORT` and keeps everything people enter in the data folder.

| | |
| --- | --- |
| Install | `bun install --frozen-lockfile` |
| Build | `bun run build` (checks the code; Bun runs it as is) |
| Start | `bun run start` (production mode) |
| Port | `PORT` (default 3000) for plain HTTP; `HTTPS_PORT` (default 443) for HTTPS once the app holds a real certificate |
| Data folder | `DATA_DIR` (default `./data`): `db/` the database, `files/` pictures and videos, `keys/` the key that unlocks saved credentials (when made by the server), `logs/` daily logs kept 21 days, `backups/tmp/`, `tools/` the downloaded ffmpeg, ffprobe and font, `acme/` the Let's Encrypt account keys and certificates |
| Also needed | Nothing to install. The app downloads its own ffmpeg and ffprobe (static builds of ffmpeg 6.0 for 64-bit Linux, checked against fixed SHA-256 checksums) into `DATA_DIR/tools` on first start, and carries its own font (Roboto Bold, Apache 2.0). Order of use: `FFMPEG_PATH`, then the downloaded copies, then a system ffmpeg. |

**First account:** there are no accounts, only a dashboard password. Unless `DASHBOARD_PASSWORD` is set, the first visit shows "Set your dashboard password" (at least 10 characters, typed twice). It is kept hashed in the database under the data folder, so it survives new releases, and is never written to the log. Whoever opens the address first sets it, so open it right after publishing; the page exists only while no password is set and allows only a few tries per 15 minutes. Change it later in Settings, Change password (this signs other browsers out). Nothing has to be set for the server to start: it answers plain HTTP on `PORT` (on 0.0.0.0) within a second, with `/health` for health checks, and only warns about what is missing (domain, email, backups, ffmpeg).

**Video tools from the dashboard:** the Server page's Video tools panel says Ready or Not ready, has **Download video tools** (progress shown as it comes; nothing is installed on the server and no special rights are used) and **Run self-test**, which makes a real one-second video with sound and text in the bundled font and reads it back.

**HTTPS from the dashboard (Let's Encrypt built in):** in the Server page's Domain and HTTPS panel, enter the domain (its DNS "A" record must point at the server, with no proxy in front). **Get test certificate** runs the Let's Encrypt flow inside the app against Let's Encrypt's staging service: the app serves the check file itself at `/.well-known/acme-challenge/` on the plain-HTTP port that already reaches it. When that works, **Switch to production** gets the real certificate. Account keys and certificates are kept in `DATA_DIR/acme`. With the real certificate the app opens its own HTTPS port (`HTTPS_PORT`, default 443), saves `https://<domain>` as its address (PUBLIC_URL, in its own settings), marks sign-in cookies Secure on https, and sends plain-http visits to the domain on to https; the check path, `/health` and the bare IP address stay on plain http. It renews by itself 30 days before expiry (checked every 10 minutes; after a failure it tries again every 12 hours and emails the alert address), loading the new certificate without a restart. A proxy's `X-Forwarded-Proto` header is trusted when present. **Opening port 443 needs the right to use low ports:** the program must run as root, or have the "cap_net_bind_service" permission, or the server must allow low ports for everyone. The panel tries it and says plainly which user the app runs as and whether 443 is blocked (not allowed, or taken by another program), with the options. A firewall in front of the server (DigitalOcean's) cannot be seen from inside; it must allow inbound 80 and 443. When port 80 cannot reach the app, the domain can be proven with a DNS record instead: choose Cloudflare DNS or DigitalOcean DNS and paste an API token that may edit DNS records (kept encrypted with the other keys; this uses only the DNS records, never Cloudflare's proxy). Serving HTTPS still needs port 443.

**Settings (environment variables):**
- `DASHBOARD_PASSWORD`: the dashboard password; when set, the set-up page is skipped and Settings cannot change it.
- `SECRET_KEY`: the key that locks saved credentials. Use the old Cloudflare app's value and imported keys work as they are. Left empty, the server makes one in `DATA_DIR/keys/secret.key` on first start (or reads `SECRET_KEY_FILE`). Keep a copy: `bun run export-secret-key` prints it. Backups never include it.
- `DOMAIN`: your domain name; `PUBLIC_URL` defaults to `https://DOMAIN` and sets the YouTube return address. An address saved on the Server page (Domain and HTTPS) wins over both. Behind a proxy that says a visit came over plain http (`X-Forwarded-Proto: http`), visits to that name are sent to https; the bare IP address is never redirected.
- `PORT`, `HTTPS_PORT` (default 443), `DATA_DIR`, `COMPOSE_CONCURRENCY` (videos put together at once, default 1), `FFMPEG_PATH`, `FFPROBE_PATH` (your own ffmpeg instead of the downloaded one), `VIDEO_TOOLS_AUTO_INSTALL` (`0` stops the automatic download at first start).
- `SMTP_URL`, `MAIL_FROM`: alert emails (failed runs, disk filling up, failed backups).
- `SPACES_BUCKET`, `SPACES_ENDPOINT` (for example `https://nyc3.digitaloceanspaces.com`), `SPACES_REGION`, `SPACES_KEY`, `SPACES_SECRET`: nightly backups.
- `CF_ACCOUNT_ID`, `CF_D1_DATABASE_ID`, `CF_API_TOKEN`: fill in the import form (optional).
- `TICK_TOKEN`: keeps the old `/api/tick` address working; the server does not need it (it has its own 30-second scheduler, and on start it catches up on a run missed earlier the same day).
- All are listed, without values, in `.env.example` (plain start) and `deploy/app.env.example` (Docker).

### On a plain droplet (how Builder publishes it)

Builder copies the code, runs the install, build and start commands above and passes port 80 to `PORT`. Nothing else is needed on the server: the video tools download themselves on first start, and HTTPS is set up from the Server page as described above. Keep `DATA_DIR` between releases. Recommended size: 2 CPU, 4 GB memory, 80 GB disk.

The `Dockerfile` and `deploy/` folder hold an older, optional set-up with Docker and Caddy for someone who runs the server themselves; the app does not need it.

## Clean-up, disk and backups

- **Clean-up (daily):** an episode's working clips are removed 7 days after it was posted and its finished video file after 30 days (both editable on the Server page). Records, scripts, sources and YouTube links stay. Episodes that are not posted (being made, failed, needing attention, waiting for review) are never touched. Saved sign-on and sign-off clips stay while in use. Deleting an episode removes its files at once.
- **Disk:** the Server page shows disk used and free; above 80% it warns (and emails), at 95% no new video is put together and the run says why.
- **Backups (nightly, after 03:00 in your time zone):** a consistent copy of the database, packed, plus the pictures, go to your DigitalOcean Space; the last 14 copies are kept. A failure emails you. "Back up now" is on the Server page. To set it up: in DigitalOcean create a Space (Spaces Object Storage, about $5 a month), then under API > Spaces Keys create a key, and put the bucket name, endpoint, region, key and secret in the settings file. Restoring is step by step in `docs/RESTORE.md`.
- **Logs:** daily files in `DATA_DIR/logs`, kept 21 days, with keys taken out.

## Phase 1 test renders (with your own keys)

Four scripts check the risky parts on the real droplet before relying on them; each prints a table and writes files under `proof-output/`.

- `HEYGEN_API_KEY=... bun run proof:avatars` lists your avatar looks and types; add two or three look ids (of different types) to render a 10-second presenter see-through and on green and see which works (a few seconds of HeyGen credit each).
- `bun run proof:key-grid proof-output/presenter-<id>-green.mp4` tries a grid of green-removal settings and saves a still of each; look at hair, glasses and edges.
- `bun run proof:render-time [clip]` times a 5-minute video at 1080p and 720p and reports peak memory; pick 1080p in Settings only if it says OK (under 30 minutes and about 3 GB).
- `bun run proof:video-tools` downloads the video tools into a scratch folder (checksums checked) and runs the one-second self-test with them.
- `bun run proof:ticker 5` makes a 5-minute ticker test across cuts and checks it moves the same pixels every frame; watch it for smoothness.

Write what you find in `docs/platform-findings.md` (part 4 has the table to fill in).

## For developers

- `bun run dev` runs locally with file watching; `bun test` runs the tests with stand-in services (real-ffmpeg tests run too when ffmpeg is installed); `bun run typecheck` checks types.
- Code: `src/server.ts` (the program: database, files, logs, scheduler and upkeep loops), `src/db` (SQLite with the same calls the old D1 code used), `src/storage` (records in SQLite, pictures on disk), `src/files` (episode and cache folders), `src/pipeline` (gather, choose, write, pictures, then for composite videos presenter clips, compose, join; `composite.ts`), `src/compose` (ffmpeg, framing, lower third and ticker pictures), `src/heygen/presenter.ts` (per-avatar placing mode, sign-on and sign-off reuse), `src/ticker`, `src/prices` (once-a-day price cache), `src/ops` (disk, clean-up, backups, logs, alert emails, the video tools download and self-test in `video-tools.ts`, Let's Encrypt in `acme.ts` (the protocol) and `https.ts` (the Server page flow, renewal), the HTTPS listener in `tls.ts`, DNS-01 providers in `dns-providers.ts`), `src/migrate/import.ts` (the import from the old app), `src/golive.ts`, `src/web` (pages; `server-routes.tsx` is the Server page and its API), `src/video` (camera settings, cards, charts, background, the picture renderer), `src/services` (real and stand-in HeyGen, YouTube, news, writing, email).
- Deploy files: `Dockerfile`, `deploy/compose.yaml`, `deploy/Caddyfile`, `deploy/setup-server.sh`, `deploy/app.env.example`; restore: `scripts/restore-backup.ts`, `docs/RESTORE.md`.
