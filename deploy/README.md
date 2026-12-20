# Deploying to the homeserver

`update.sh` checks GitHub for new commits on `main`. When there are any, it pulls them and rebuilds the container. When there are none, it does nothing. A cron job runs it every 5 minutes.

## One-time setup (on the server)

1. **Give the server read-only access to the private repo** with a deploy key:
   ```sh
   ssh-keygen -t ed25519 -f ~/.ssh/homeserver-dash -N "" -C homeserver-dash-deploy
   cat ~/.ssh/homeserver-dash.pub
   ```
   On GitHub, add the printed key under the repo's **Settings → Deploy keys**. Leave "Allow write access" off. Then add this to `~/.ssh/config`:
   ```
   Host github-homeserver-dash
     HostName github.com
     User git
     IdentityFile ~/.ssh/homeserver-dash
     IdentitiesOnly yes
   ```

2. **Clone and start it:**
   ```sh
   sudo mkdir -p /opt/homeserver-dash && sudo chown "$USER" /opt/homeserver-dash
   git clone github-homeserver-dash:pkluge-dev/homeserver-dash.git /opt/homeserver-dash
   cd /opt/homeserver-dash
   docker compose up -d --build
   ```
   The user needs to be in the `docker` group, or run the cron job as root.
   Disk stats measure `/var/lib/homeserver-dash` (the root disk) by default. To measure another disk, create a `.env` file with `DISK_MOUNT=/path/on/that/disk`.

3. **Schedule the update check** (`crontab -e`):
   ```
   */5 * * * * flock -n /tmp/homeserver-dash-update.lock /opt/homeserver-dash/deploy/update.sh >> /var/log/homeserver-dash-update.log 2>&1
   ```
   `flock` stops a second run from starting while a slow build is still going. Make sure the log file is writable by the cron user, or log to `~/homeserver-dash-update.log` instead.

## What happens on a push

- **New commits:** the script fast-forwards, rebuilds the image, and replaces the container. Old images are pruned.
- **Build fails:** the old container keeps running. The error is in the log, and the script tries again on its next run.
- **Local edits on the server:** if someone edited files on the server, `--ff-only` refuses to merge and nothing changes. Remove the edits with `git status` and `git checkout .`.

Everything pushed to `main` goes live within about 5 minutes, so push only what works.
