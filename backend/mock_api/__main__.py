"""Run the mock service on loopback with an explicit development opt-in."""

import argparse

import uvicorn

from .scenarios import SCENARIOS
from .server import create_app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scenario", choices=SCENARIOS, default="healthy-athlete")
    parser.add_argument("--port", type=int, default=8010)
    args = parser.parse_args()
    uvicorn.run(create_app(default_scenario=args.scenario), host="127.0.0.1", port=args.port, access_log=False)


if __name__ == "__main__":
    main()
