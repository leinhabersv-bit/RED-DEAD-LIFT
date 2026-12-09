# RED-DEAD-LIFT

## Backend setup and tests

Install Python 3.13 and run these commands from the repository root. The
supported development setup uses a root-level `.venv`. Uvicorn can use
`uvloop` on macOS and Linux and falls back to Python's asyncio on Windows.

### Windows PowerShell

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
.\.venv\Scripts\python.exe -m pytest -q
```

To run the same suite with `backend/` as the working directory:

```powershell
cd backend
..\.venv\Scripts\python.exe -m pytest -q
```

### macOS Terminal

```sh
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt
./.venv/bin/python -m pytest -q
```

To run the same suite with `backend/` as the working directory:

```sh
cd backend
../.venv/bin/python -m pytest -q
```

Both working directories use the root `pytest.ini` to resolve imports from
`backend/`. The health tests run without external service credentials.
