"""Keep Vercel routing aligned with the account and public FastAPI application."""

import json
import re
from pathlib import Path

from backend.app.main import create_app
from backend.app.personalization.repository import InMemoryUserIntelligenceRepository


def test_vercel_forwards_backend_paths():
    config = json.loads((Path(__file__).resolve().parents[2] / "vercel.json").read_text())
    routes = [item["source"] for item in config["rewrites"] if item["destination"] == "/api/index"]
    app = create_app(enable_personalization=True, repository=InMemoryUserIntelligenceRepository())
    for path in app.openapi()["paths"]:
        if path.startswith("/api/"):
            assert any(re.fullmatch(pattern, path) for pattern in routes), path
