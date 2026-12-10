import os

import pytest


@pytest.fixture(autouse=True)
def enable_synthetic_demo(monkeypatch):
    for name in tuple(os.environ):
        if name.startswith(("SUPABASE_", "ADAPTION_", "ELEVENLABS_")):
            monkeypatch.delenv(name)
    monkeypatch.setenv("SAFEMOVE_ENV", "development")
    monkeypatch.setenv("SAFEMOVE_ENABLE_MOCK", "1")
