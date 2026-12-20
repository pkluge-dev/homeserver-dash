# Deploying to the homeserver

`update.sh` checks GitHub for new commits on `main`. When there are any, it pulls them and rebuilds the container. When there are none, it does nothing. A cron job runs it every 5 minutes. The script works from wherever the repo is cloned; this guide uses `~/homeserver-dash`.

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
   */5 * * * * flock -n /tmp/homeserver-dash-update.lock $HOME/homeserver-dash/deploy/update.sh >> $HOME/homeserver-dash-update.log 2>&1
   ```
   `flock` stops a second run from starting while a slow build is still going. To check what happened, run `tail ~/homeserver-dash-update.log`.

## What happens on a push

- **New commits:** the script fast-forwards, rebuilds the image, and replaces the container. Old images are pruned.
- **Build fails:** the old container keeps running. The error is in the log, and the script tries again on its next run.
- **Local edits on the server:** if someone edited tracked files on the server, `--ff-only` refuses to merge and nothing changes. Remove the edits with `git status` and `git checkout .`. Untracked files such as `.env` and `docker-compose.override.yml` are never touched.

Everything pushed to `main` goes live within about 5 minutes, so push only what works.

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
