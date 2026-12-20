# Homeserver Dash

A small web dashboard for controlling the Docker containers on a home server. It runs as a single container: a React page served by a FastAPI backend that talks to the host's Docker daemon.

## Features

- **System:** host CPU and RAM usage, each with a 2-minute chart sampled on the server, plus disk usage.
- **Ports:** every host port published by a container. A port shows as *in use* when its container is running, and as *reserved* when its container is stopped but would claim the port on start.
- **Containers:** running and stopped containers, grouped by Compose project, with a search box. Each one shows its status, uptime, exit code, health, out-of-memory kills, restart count, image, ID and ports.
  - **Start / Stop / Restart:** press and hold for 1.5 s, so a stray click can't stop anything. The dashboard can't stop or restart its own container.
  - **CPU · RAM check:** measures one container's CPU and memory on demand (about 1 s per container, so it isn't polled).
  - **Logs:** streams the last 200 lines, then follows new output live.
  - **Terminal:** runs one-off shell commands inside a container (`sh -c`, 60 s limit). It isn't an interactive terminal, so `vim` and `top` won't work.
- **Activity:** a log of every start, stop, restart and command: when, who and on which container. Behind Cloudflare Access, *who* is the logged-in email. It's kept in a Docker volume, so it survives redeploys.
- **Version:** the footer shows which commit is running.
- **Docker down:** if Docker is unreachable, the page still loads and says why.

## ⚠️ Security

The dashboard mounts `/var/run/docker.sock`, which gives it **full, root-equivalent control of the host**, and anyone who can open it can run commands in your containers. The dashboard has **no login of its own**.

- Never expose port 8000 to the internet.
- For remote access, put it behind an authenticating proxy, for example a Cloudflare Tunnel with Cloudflare Access (see [deploy/README.md](deploy/README.md)).
- Anyone who can reach port 8000 on your local network has full control.

Built-in protections:
- **Cross-site protection:** every state-changing request must carry an `X-Requested-With` header. That stops other websites open in your browser from sending commands.
- **Limited disk access:** disk stats read a single read-only directory, not the host's whole filesystem.

## Quick start

Requires Docker with Compose.

```sh
git clone https://github.com/pkluge-dev/homeserver-dash.git
cd homeserver-dash
docker compose up -d --build
```

Then open <http://localhost:8000>.

### Configuration

Optional, in a `.env` file next to `docker-compose.yml` (git-ignored):

| Variable | Default | Purpose |
|---|---|---|
| `DISK_MOUNT` | `/var/lib/homeserver-dash` | Any directory on the disk whose usage you want to see. Docker creates it if it's missing. On Docker Desktop for Windows, use `.` to measure the drive the project sits on. |

Server-only additions, such as a Cloudflare tunnel, go in `docker-compose.override.yml`, which is git-ignored and merged by Compose automatically.

## Deploying to a server with auto-updates

[deploy/README.md](deploy/README.md) covers the full setup: cloning to the server, a cron job that pulls `main` and rebuilds when it changes, and adding a Cloudflare tunnel.

## Development

Run the backend and frontend separately, with live reload:

```sh
# Terminal 1: API on :8000 (needs access to a Docker daemon)
cd backend
pip install -r requirements.txt
uvicorn main:app --reload

# Terminal 2: UI on :5173; requests to /api are forwarded to :8000
cd frontend
npm install
npm run dev
```

Every push runs [CI](.github/workflows/ci.yml): it builds the image, runs the self-checks, and smoke-tests the app without Docker access. To run the self-checks yourself, inside the container:

```sh
docker compose exec app python test_main.py
```

### Project layout

```
backend/main.py        FastAPI app: API routes + serves the built frontend
backend/test_main.py   assert-based checks (CPU % and memory maths, port mapping)
frontend/src/main.jsx  the whole UI (React, no other runtime dependencies)
frontend/src/style.css styles
deploy/update.sh       pull-and-rebuild script for the server
Dockerfile             builds the frontend with Node, then runs it with Python
```

### API

| Method | Path | Description |
|---|---|---|
| GET | `/api/health` | `{"status": "ok", "version": "<commit>"}` |
| GET | `/api/stats` | Host CPU %, memory and disk usage, plus 2 minutes of CPU/RAM history |
| GET | `/api/containers` | All containers with status, ports, health, … |
| GET | `/api/containers/{id}/usage` | One container's CPU % and memory in use (takes ~1 s) |
| GET | `/api/containers/{id}/logs?tail=200` | Streams logs as plain text until the client disconnects |
| POST | `/api/containers/{id}/start` · `/stop` · `/restart` | Start, stop or restart a container |
| POST | `/api/containers/{id}/exec` | Run `{"cmd": "..."}` and return the output and exit code |
| GET | `/api/audit?limit=100` | The action log, newest first |

POST requests need the header `X-Requested-With: homeserver-dash`.
