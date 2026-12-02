# Restoring from a backup

Every night the server copies its database and pictures to your DigitalOcean Space and keeps the last 14 copies. These steps bring a copy back, on the same droplet or on a fresh one. They take about 15 minutes.

You need: the Space's name, endpoint, region, key and secret (the `SPACES_` lines of `/etc/dailynews/app.env`), and the key that unlocks your saved credentials (the one `bun run export-secret-key` printed, kept in your password manager). Without that key everything comes back except the saved keys, which you then type in again in Settings.

## On a fresh droplet

1. Create the droplet (2 CPU, 4 GB, Ubuntu 24.04), copy the app's folder to it, and run `sudo bash deploy/setup-server.sh`.
2. Point your domain's A record at the new droplet's address (if it changed) and wait until it answers.
3. Fill in `/etc/dailynews/app.env` as before (`sudo nano /etc/dailynews/app.env`): `DOMAIN`, `ACME_EMAIL`, `DASHBOARD_PASSWORD`, the `SPACES_` lines, and `SECRET_KEY` set to your kept key.
4. Build the app without starting it:
   `sudo docker compose --env-file /etc/dailynews/app.env -f deploy/compose.yaml build`
5. See which backups there are:
   `sudo docker compose --env-file /etc/dailynews/app.env -f deploy/compose.yaml run --rm app bun run restore-backup`
6. Bring back the newest (or name one from the list):
   `sudo docker compose --env-file /etc/dailynews/app.env -f deploy/compose.yaml run --rm app bun run restore-backup latest`
7. Start everything:
   `sudo docker compose --env-file /etc/dailynews/app.env -f deploy/compose.yaml up -d`
8. Open `https://<your domain>`, sign in, and check the Dashboard and each show's episodes. On the Server tab of Settings, check the go-live switch is as you want it (it comes back as it was in the backup). Press each Test button in Settings.

## On the same droplet

1. Stop the app (Caddy can keep running):
   `sudo docker compose --env-file /etc/dailynews/app.env -f deploy/compose.yaml stop app`
2. Run steps 5 and 6 above. The current database is kept beside the restored one as `app.sqlite.before-restore-<time>`, so nothing is lost.
3. Start it again: `sudo docker compose --env-file /etc/dailynews/app.env -f deploy/compose.yaml start app`

## Good to know

- Finished video files are not in the backup (they are on YouTube, and clean-up removes them after 30 days anyway). Episode records, scripts, sources, links, shows, prompts, settings, backgrounds and graphics are.
- If the saved keys cannot be read after a restore, the settings file's `SECRET_KEY` is not the key the backup was made with: set it to your kept key and restart, or re-enter the keys in Settings.
- Without Docker: stop the app, run `bun run restore-backup latest` in the app's folder with the same `DATA_DIR` and `SPACES_` settings, and start it again.
