import os
from pathlib import Path
from typing import Literal

import docker
import psutil
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles

app = FastAPI()
client = docker.from_env()  # talks to the host daemon via the mounted /var/run/docker.sock


@app.get("/api/health")
def health():
    return {"status": "ok"}


# Host root is bind-mounted read-only so disk usage reflects the host, not the container layer.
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
            "ports": sorted({f"{b['HostPort']}->{p}" for p, binds in c.ports.items() if binds for b in binds}),
            "started_at": None if state["StartedAt"] == NEVER else state["StartedAt"],
            "finished_at": None if state["FinishedAt"] == NEVER else state["FinishedAt"],
            "exit_code": state["ExitCode"],
            "oom_killed": state["OOMKilled"],
            "health": state.get("Health", {}).get("Status"),  # absent when no healthcheck is defined
            "restart_count": c.attrs["RestartCount"],
            "project": c.labels.get("com.docker.compose.project"),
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


@app.post("/api/containers/{container_id}/{action}")
def control(container_id: str, action: Literal["start", "stop"]):
    getattr(get_container(container_id), action)()
    return {"status": "ok"}


# Serve the built React app; only present inside the Docker image.
static = Path(__file__).parent / "static"
if static.is_dir():
    app.mount("/", StaticFiles(directory=static, html=True), name="static")
