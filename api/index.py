"""Expose the existing FastAPI application through Vercel's Python runtime."""

from backend.app.main import app

__all__ = ["app"]
