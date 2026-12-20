import json
import os
import socket
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

import docker
import psutil
import requests
from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

SAMPLE_SECONDS = 2
HISTORY = 60  # samples kept: 60 x 2 s = 2 min
samples = deque(maxlen=HISTORY)  # appended by one thread, read by request threads; deque ops are thread-safe


def sample_forever():
    # One sampler for everyone: every browser tab sees the same numbers, and the history survives page reloads.
    while True:
        cpu = psutil.cpu_percent(interval=SAMPLE_SECONDS)  # blocks for exactly one sample window
        samples.append({"cpu": cpu, "mem": psutil.virtual_memory().percent})


@asynccontextmanager
async def lifespan(app):
    threading.Thread(target=sample_forever, daemon=True).start()
    yield


app = FastAPI(lifespan=lifespan)
# Docker sets a container's hostname to its short ID, which identifies the dashboard's own container.
SELF_ID = socket.gethostname()
VERSION = os.environ.get("GIT_SHA", "dev")  # baked in at build time by deploy/update.sh
_client = None


def docker_client():
    # Connected lazily, so the page still loads (and says why) when the Docker daemon is unreachable.
    global _client
    if _client is None:
        _client = docker.from_env()  # the host daemon, via the mounted /var/run/docker.sock
    return _client


@app.exception_handler(docker.errors.DockerException)
@app.exception_handler(requests.exceptions.ConnectionError)
async def docker_error(request: Request, e: Exception):
    if isinstance(e, docker.errors.APIError):  # the daemon answered but refused, e.g. a port already in use
        return JSONResponse({"detail": e.explanation or str(e)}, status_code=400)
    return JSONResponse({"detail": "Docker is unreachable: is /var/run/docker.sock mounted and the daemon running?"}, status_code=503)


@app.middleware("http")
async def require_csrf_header(request: Request, call_next):
    # A custom header can't be sent cross-site without a CORS preflight, which this app never allows,
    # so any other website open in the browser can't trigger state-changing requests.
    if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get("X-Requested-With") != "homeserver-dash":
        return JSONResponse({"detail": "missing X-Requested-With header"}, status_code=403)
    return await call_next(request)


@app.get("/api/health")
def health():
    return {"status": "ok", "version": VERSION}


# A single host directory is bind-mounted read-only; statvfs on it reports the usage of the whole disk it lives on.
DISK_PATH = os.environ.get("DISK_PATH", "/")


@app.get("/api/stats")
def stats():
    mem = psutil.virtual_memory()
    disk = psutil.disk_usage(DISK_PATH)
    return {
        "cpu": samples[-1]["cpu"] if samples else None,
        "mem": {"percent": mem.percent, "used": mem.total - mem.available, "total": mem.total},
        "disk": {"percent": disk.percent, "used": disk.used, "total": disk.total},
        "history": {"cpu": [x["cpu"] for x in samples], "mem": [x["mem"] for x in samples], "interval": SAMPLE_SECONDS},
    }


NEVER = "0001-01-01T00:00:00Z"  # Docker's placeholder for "not set"


def port_map(c):
    """Host ports a container publishes. Running: the actual bindings. Stopped: the configured ones it would claim on start."""
    src = c.ports if c.status == "running" else (c.attrs["HostConfig"].get("PortBindings") or {})
    seen, out = set(), []
    for spec, binds in src.items():
        target, _, proto = spec.partition("/")
        for b in binds or []:
            host = b.get("HostPort") or ""
            if host.isdigit() and (host, proto) not in seen:  # skips unassigned ports; dedups IPv4/IPv6 twins
                seen.add((host, proto))
                out.append({"host": int(host), "proto": proto or "tcp", "target": int(target)})
    return sorted(out, key=lambda p: (p["host"], p["proto"]))


@app.get("/api/containers")
def containers():
    # list() already inspects every container, so all fields below come at no extra cost.
    result = []
    for c in docker_client().containers.list(all=True):
        state = c.attrs["State"]
        result.append({
            "id": c.short_id,
            "name": c.name,
            "image": c.attrs["Config"]["Image"],
            "status": c.status,
            "ports": port_map(c),
            "started_at": None if state["StartedAt"] == NEVER else state["StartedAt"],
            "finished_at": None if state["FinishedAt"] == NEVER else state["FinishedAt"],
            "exit_code": state["ExitCode"],
            "oom_killed": state["OOMKilled"],
            "health": state.get("Health", {}).get("Status"),  # absent when no healthcheck is defined
            "restart_count": c.attrs["RestartCount"],
            "project": c.labels.get("com.docker.compose.project"),
            "is_self": c.id.startswith(SELF_ID),
        })
    return result


def get_container(container_id):
    try:
        return docker_client().containers.get(container_id)
    except docker.errors.NotFound:
        raise HTTPException(404, "container not found")


def cpu_percent(s):
    """CPU % from one Docker stats sample, same formula as `docker stats` (100% = one full core)."""
    cpu, pre = s["cpu_stats"], s["precpu_stats"]
    cpu_delta = cpu["cpu_usage"]["total_usage"] - pre.get("cpu_usage", {}).get("total_usage", 0)
    sys_delta = cpu.get("system_cpu_usage", 0) - pre.get("system_cpu_usage", 0)
    if cpu_delta <= 0 or sys_delta <= 0:
        return 0.0
    cpus = cpu.get("online_cpus") or len(cpu["cpu_usage"].get("percpu_usage") or [1])
    return round(cpu_delta / sys_delta * cpus * 100, 1)


def mem_usage(s):
    """Memory in use from one Docker stats sample, same as `docker stats`: page cache that can be reclaimed doesn't count."""
    m = s.get("memory_stats") or {}
    if "usage" not in m:  # empty while a container is starting or stopping
        return None
    st = m.get("stats", {})
    cache = st.get("inactive_file", st.get("total_inactive_file", 0))  # cgroup v2 / v1 names
    return {"used": max(0, m["usage"] - cache), "limit": m.get("limit")}


@app.get("/api/containers/{container_id}/usage")
def container_usage(container_id: str):
    c = get_container(container_id)
    if c.status != "running":
        raise HTTPException(409, "container is not running")
    # Docker waits ~1-2 s to take two samples; FastAPI runs this sync handler in a thread, so other requests aren't blocked.
    s = c.stats(stream=False)
    return {"cpu": cpu_percent(s), "mem": mem_usage(s)}


# shortcut: one JSON line per action, never rotated (about 200 bytes each); add rotation if it ever passes a few MB.
AUDIT_FILE = Path(os.environ.get("AUDIT_FILE", Path(__file__).parent / "data" / "audit.jsonl"))
audit_lock = threading.Lock()


def audit(request: Request, container, action, detail=None):
    # Behind Cloudflare Access this header holds the logged-in email. Requests that reach port 8000 directly
    # could set it themselves, so it is only trustworthy once the published port is closed.
    who = request.headers.get("Cf-Access-Authenticated-User-Email") or f"local ({request.client.host if request.client else '?'})"
    entry = {"time": datetime.now(timezone.utc).isoformat(timespec="seconds"), "who": who,
             "container": container.name, "action": action, "detail": detail}
    with audit_lock:
        AUDIT_FILE.parent.mkdir(parents=True, exist_ok=True)
        with AUDIT_FILE.open("a", encoding="utf-8") as f:
            f.write(json.dumps(entry) + "\n")


@app.get("/api/audit")
def audit_log(limit: int = 100):
    if not AUDIT_FILE.exists():
        return []
    with audit_lock, AUDIT_FILE.open(encoding="utf-8") as f:
        last = deque(f, maxlen=max(1, min(limit, 1000)))
    return [json.loads(line) for line in reversed(last)]  # newest first


@app.get("/api/containers/{container_id}/logs")
def stream_logs(container_id: str, tail: int = 200):
    stream = get_container(container_id).logs(stream=True, follow=True, tail=max(0, min(tail, 5000)))

    async def gen():
        try:
            while (chunk := await run_in_threadpool(next, stream, None)) is not None:
                yield chunk
        finally:
            # Runs when the browser disconnects too: closing the socket unblocks the thread waiting in next().
            stream.close()

    return StreamingResponse(gen(), media_type="text/plain; charset=utf-8")


EXEC_TIMEOUT = 60  # seconds; stops `top`, `tail -f` and the like from holding a server thread forever
EXEC_MAX_OUTPUT = 100_000  # characters returned to the browser
# Wraps the command in `timeout` when the container has it (BusyBox or coreutils); the command is passed
# as an argument, never spliced into the script, so no quoting issues.
EXEC_WRAPPER = f'if command -v timeout >/dev/null 2>&1; then exec timeout {EXEC_TIMEOUT} sh -c "$1"; else exec sh -c "$1"; fi'


class ExecRequest(BaseModel):
    cmd: str


@app.post("/api/containers/{container_id}/exec")
def exec_command(container_id: str, body: ExecRequest, request: Request):
    c = get_container(container_id)
    if c.status != "running":
        raise HTTPException(409, "container is not running")
    if not body.cmd.strip():
        raise HTTPException(422, "empty command")
    audit(request, c, "exec", body.cmd)  # logged before running, so even a command that hangs is on record
    started = time.monotonic()
    code, out = c.exec_run(["sh", "-c", EXEC_WRAPPER, "sh", body.cmd])
    text = out.decode("utf-8", errors="replace")
    truncated = len(text) > EXEC_MAX_OUTPUT
    return {
        "exit_code": code,
        "output": text[-EXEC_MAX_OUTPUT:] if truncated else text,  # keep the tail: errors usually come last
        "truncated": truncated,
        # Exit codes differ (GNU timeout: 124, BusyBox: 143), so judge by elapsed time.
        "timed_out": code != 0 and time.monotonic() - started >= EXEC_TIMEOUT,
    }


@app.post("/api/containers/{container_id}/{action}")
def control(container_id: str, action: Literal["start", "stop", "restart"], request: Request):
    c = get_container(container_id)
    if action != "start" and c.id.startswith(SELF_ID):
        raise HTTPException(409, f"refusing to {action} the dashboard's own container")
    audit(request, c, action)
    getattr(c, action)()
    return {"status": "ok"}


# Serve the built React app; only present inside the Docker image.
static = Path(__file__).parent / "static"
if static.is_dir():
    app.mount("/", StaticFiles(directory=static, html=True), name="static")
