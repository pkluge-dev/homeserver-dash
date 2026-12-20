# Deploying to the homeserver

`update.sh` checks GitHub for new commits on `main`. When there are any and [CI](../.github/workflows/ci.yml) has passed for them, it pulls them, rebuilds the container, and checks that the new version answers. If it doesn't, it rolls back. When there's nothing new, it does nothing. A cron job runs it every hour. The script works from wherever the repo is cloned; this guide uses `~/homeserver-dash`.

## One-time setup (on the server)

1. **Clone and start it.** Your user needs to be in the `docker` group.
   ```sh
   git clone https://github.com/pkluge-dev/homeserver-dash.git ~/homeserver-dash
   cd ~/homeserver-dash
   docker compose up -d --build
   ```
   Disk stats measure `/var/lib/homeserver-dash` (the root disk) by default. To measure another disk, create `~/homeserver-dash/.env` with `DISK_MOUNT=/path/on/that/disk`.

2. **Schedule the update check** (`crontab -e`):
   ```
   0 * * * * flock -n /tmp/homeserver-dash-update.lock $HOME/homeserver-dash/deploy/update.sh >> $HOME/homeserver-dash-update.log 2>&1
   ```
   `flock` stops a second run from starting while a slow build is still going. To check what happened, run `tail ~/homeserver-dash-update.log`.

## What happens on a push

- **CI still running or failed:** nothing is deployed. The log says `CI pending` or `CI failure`, and the script checks again next hour.
- **CI passed:** the script fast-forwards, rebuilds the image (stamped with the commit, shown in the page footer), replaces the container, and waits up to a minute for the new version to answer `/api/health`. Old images are pruned.
- **Build fails or the new version doesn't answer:** the script goes back to the previous commit and rebuilds it, so the last good version keeps running. The bad commit is written to `.deploy-failed` and skipped until a newer commit arrives. The log says `rolling back`.
- **Local edits on the server:** if someone edited tracked files on the server, `--ff-only` refuses to merge and nothing changes. Remove the edits with `git status` and `git checkout .`. Untracked files such as `.env` and `docker-compose.override.yml` are never touched.

Everything pushed to `main` goes live within the hour, so push only what works.

## Optional: remote access through a Cloudflare Tunnel

The tunnel lives entirely on the server, in two git-ignored files, so its token never reaches GitHub.

1. **Create the tunnel** in Cloudflare: Zero Trust → Networks → Tunnels → *Create a tunnel* → Cloudflared.
   - Copy the token it shows.
   - Under **Public hostname**, point your hostname at `HTTP` → `app:8000`. `app` is the dashboard's name on the Docker network.
2. **Protect it with Access:** Zero Trust → Access → Applications → add a *self-hosted* application for that hostname, with a policy that allows only you. **Without this, anyone with the URL controls your server.**
3. **Save the token** in `~/homeserver-dash/.env` (then `chmod 600 .env`):
   ```sh
   TUNNEL_TOKEN=eyJh...
   ```
4. **Create `~/homeserver-dash/docker-compose.override.yml`:**
   ```yaml
   services:
     cloudflared:
       image: cloudflare/cloudflared:latest
       command: tunnel --no-autoupdate run
       environment:
         TUNNEL_TOKEN: ${TUNNEL_TOKEN}
       depends_on: [app]
       restart: unless-stopped
   ```
   To allow access *only* through the tunnel, also remove the dashboard's published port by adding this to the same file:
   ```yaml
     app:
       ports: !reset []
   ```
5. **Start it:** `docker compose up -d`. The tunnel shows as *Healthy* in Cloudflare within a few seconds.

The update script doesn't pull new `cloudflared` images. Update it now and then with `docker compose pull cloudflared && docker compose up -d`.

Since `.env` and the override file exist only on the server, keep a backup of both outside GitHub, for example in your password manager.
