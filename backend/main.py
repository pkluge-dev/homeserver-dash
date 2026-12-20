from pathlib import Path

import docker
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

app = FastAPI()
client = docker.from_env()  # talks to the host daemon via the mounted /var/run/docker.sock


@app.get("/api/health")
def health():
    return {"status": "ok"}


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
        for c in client.containers.list()  # running only
    ]


# Serve the built React app; only present inside the Docker image.
static = Path(__file__).parent / "static"
if static.is_dir():
    app.mount("/", StaticFiles(directory=static, html=True), name="static")
