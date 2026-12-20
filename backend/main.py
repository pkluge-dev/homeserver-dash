import os
import socket
import time
from pathlib import Path
from typing import Literal

import docker
import psutil
from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel
from fastapi.staticfiles import StaticFiles

app = FastAPI()
client = docker.from_env()  # talks to the host daemon via the mounted /var/run/docker.sock
# Docker sets a container's hostname to its short ID, which identifies the dashboard's own container.
SELF_ID = socket.gethostname()


@app.middleware("http")
async def require_csrf_header(request: Request, call_next):
    # A custom header can't be sent cross-site without a CORS preflight, which this app never allows,
    # so any other website open in the browser can't trigger state-changing requests.
    if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get("X-Requested-With") != "homeserver-dash":
        return JSONResponse({"detail": "missing X-Requested-With header"}, status_code=403)
    return await call_next(request)


@app.get("/api/health")
def health():
    return {"status": "ok"}


# A single host directory is bind-mounted read-only; statvfs on it reports the usage of the whole disk it lives on.
DISK_PATH = os.environ.get("DISK_PATH", "/")


@app.get("/api/stats")
def stats():
    mem = psutil.virtual_memory()
    disk = psutil.disk_usage(DISK_PATH)
    return {
        "cpu": psutil.cpu_percent(interval=None),  # since previous call; the poll interval is the sample window
        "mem": {"percent": mem.percent, "used": mem.total - mem.available, "total": mem.total},
        "disk": {"percent": disk.percent, "used": disk.used, "total": disk.total},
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
    for c in client.containers.list(all=True):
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
        return client.containers.get(container_id)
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


@app.get("/api/containers/{container_id}/cpu")
def container_cpu(container_id: str):
    c = get_container(container_id)
    if c.status != "running":
        raise HTTPException(409, "container is not running")
    # Docker waits ~1-2 s to take two samples; FastAPI runs this sync handler in a thread, so other requests aren't blocked.
    return {"cpu": cpu_percent(c.stats(stream=False))}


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
def exec_command(container_id: str, body: ExecRequest):
    c = get_container(container_id)
    if c.status != "running":
        raise HTTPException(409, "container is not running")
    if not body.cmd.strip():
        raise HTTPException(422, "empty command")
    started = time.monotonic()
    try:
        code, out = c.exec_run(["sh", "-c", EXEC_WRAPPER, "sh", body.cmd])
    except docker.errors.APIError as e:
        raise HTTPException(400, e.explanation or str(e))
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
def control(container_id: str, action: Literal["start", "stop"]):
    c = get_container(container_id)
    if action == "stop" and c.id.startswith(SELF_ID):
        raise HTTPException(409, "refusing to stop the dashboard's own container")
    getattr(c, action)()
    return {"status": "ok"}


# Serve the built React app; only present inside the Docker image.
static = Path(__file__).parent / "static"
if static.is_dir():
    app.mount("/", StaticFiles(directory=static, html=True), name="static")
