"""Run the same VUI pilot on either supported window and keep per-cell results."""

import argparse
import json
import shlex
import subprocess
import sys
from pathlib import Path

from fixtures import CASES, SUITE
from server import STANDS, WINDOWS


def commands(args):
    """Yield short agent tasks, mixed workloads and tokenizer-calibrated sweeps."""
    dossier = 12288 if args.window == 32768 else 96000
    core = ("report", "rust", "audit", "incident")
    cells = [
        (f"{case}-solo", ["run", "--case", case]) for case in CASES if case != "vision"
    ]
    cells += [
        (f"{case}-dossier", ["run", "--case", case, "--dossier-tokens", str(dossier)])
        for case in core
    ]
    for clients in (1, 2, 4):
        cells.append((f"context-c{clients}", ["context", "--clients", str(clients)]))
        if clients > 1:
            cells.append(
                (
                    f"mixed-c{clients}",
                    ["run", "--case", "mixed", "--clients", str(clients)],
                )
            )
    for label, command in cells:
        argv = [
            sys.executable,
            str(SUITE / "run.py"),
            *command,
            "--stand",
            args.stand,
            "--model",
            args.model,
            "--window",
            str(args.window),
            "--repeat",
            str(args.repeat),
            "--series",
            f"{args.series}-{label}",
            "--out",
            str(args.out / label),
        ]
        if args.hourly_rate is not None:
            argv += ["--hourly-rate", str(args.hourly_rate)]
        yield label, argv


def main():
    """Validate all cells on request or execute the suite and index failures."""
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--stand", required=True, choices=STANDS)
    cli.add_argument("--window", required=True, type=int, choices=WINDOWS)
    cli.add_argument("--model", default="qwen122b-fp8")
    cli.add_argument("--out", required=True, type=Path)
    cli.add_argument("--repeat", type=int, default=1)
    cli.add_argument("--hourly-rate", type=float)
    cli.add_argument("--series", default="vui-pilot")
    cli.add_argument("--dry-run", action="store_true")
    args = cli.parse_args()
    args.out = args.out.resolve()
    if args.repeat < 1 or args.out.is_relative_to(SUITE.parent):
        cli.error("Укажите положительный repeat и новый каталог вне benchmarks")
    if args.dry_run:
        for _, command in commands(args):
            print(shlex.join(command))
        return 0
    args.out.mkdir(parents=True, exist_ok=False)
    failed = False
    for label, command in commands(args):
        code = subprocess.run(command).returncode
        with (args.out / "index.jsonl").open("a") as sink:
            print(json.dumps({"cell": label, "exit": code}), file=sink)
        failed |= code != 0
        if code != 0 and not (args.out / label / "summary.json").exists():
            break
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
