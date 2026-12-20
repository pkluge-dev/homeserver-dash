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


@app.get("/api/containers")
def containers():
    return [
        {
            "id": c.short_id,
            "name": c.name,
            "image": c.attrs["Config"]["Image"],
            "status": c.status,
            "ports": sorted({f"{b['HostPort']}->{p}" for p, binds in c.ports.items() if binds for b in binds}),
        }
        for c in client.containers.list(all=True)
    ]


@app.post("/api/containers/{container_id}/{action}")
def control(container_id: str, action: Literal["start", "stop"]):
    try:
        c = client.containers.get(container_id)
    except docker.errors.NotFound:
        raise HTTPException(404, "container not found")
    getattr(c, action)()
    return {"status": "ok"}


# Serve the built React app; only present inside the Docker image.
static = Path(__file__).parent / "static"
if static.is_dir():
    app.mount("/", StaticFiles(directory=static, html=True), name="static")
