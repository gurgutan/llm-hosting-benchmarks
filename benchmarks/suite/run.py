"""Prepare, execute, and score VUI agent and long-context benchmarks."""

import argparse
import concurrent.futures
import json
import math
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

from context import corpus, sized, sweep
from fixtures import CASES, SNAPSHOT, SUITE, prepare, snapshot_digest, write_json
from grading import grade
from server import STANDS, WINDOWS, Server


def percentile(values, fraction):
    """Use nearest-rank percentiles and retain the sample size."""
    return sorted(values)[math.ceil(len(values) * fraction) - 1] if values else None


def execute(command, cwd, env, prompt, logdir, timeout):
    """Keep raw events and kill the agent process group if the run expires."""
    with (
        (logdir / "events.jsonl").open("w") as out,
        (logdir / "stderr.log").open("w") as err,
    ):
        with subprocess.Popen(
            command,
            cwd=cwd,
            env=env,
            stdin=subprocess.PIPE,
            stdout=out,
            stderr=err,
            start_new_session=True,
            text=True,
        ) as process:
            try:
                process.communicate(prompt, timeout=timeout)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.communicate()
                return "timeout"
            return process.returncode


def agent_work(server, args, index, wave, config):
    """Prepare inputs before a wave, so fixtures and grading do not affect timing."""
    case = args.case
    if case == "mixed":
        case = "rust" if index == 0 else "review"
    directory = args.out / f"wave-{wave:03}-client-{index:02}"
    directory.mkdir()
    work = directory / "work"
    prompt = prepare(case, work)
    prompt += "\nРабочая область задания — текущий каталог. Используйте только выданные материалы и локальные инструменты."
    expected, count = None, None
    if args.dossier_tokens:
        if args.dossier_tokens < 512 or args.dossier_tokens > server.window - 12288:
            raise ValueError(
                "Для агентского досье оставьте 12288 токенов на инструменты и ответ."
            )
        turns, expected, count = sized(
            server,
            corpus(),
            args.dossier_tokens,
            f"{args.series}-{case}-{wave}-{index}",
        )
        dossier = turns[1]["content"].rsplit("\n", 1)[0]
        prompt = (
            prompt + "\nТакже запишите три кода из досье в result/context.json "
            "с ключами first, middle, last.\n" + dossier
        )
    command = [
        "opencode",
        "run",
        "--standalone",
        "--auto",
        "--format",
        "json",
        "--model",
        server.model_id,
    ]
    env = dict(
        os.environ,
        OPENCODE_CONFIG=str(config),
        BENCH_PYTHON=os.environ.get("BENCH_PYTHON", sys.executable),
    )
    for variable in (
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "XDG_CACHE_HOME",
    ):
        env[variable] = str(directory / variable.lower())
    return case, work, directory, prompt, command, env, expected, count


def run_agent(job, timeout):
    """Measure from agent process launch through its final exit."""
    case, work, directory, prompt, command, env, _, count = job
    started, tick = time.time(), time.perf_counter()
    code = execute(command, work, env, prompt, directory, timeout)
    elapsed = time.perf_counter() - tick
    with (directory / "events.jsonl").open() as stream:
        steps, tools = [], []
        for line in stream:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            part = event.get("part", {})
            if event.get("type") == "step_finish":
                steps.append(part.get("tokens", {}))
            if part.get("type") == "tool":
                tools.append(part.get("tool"))
    return {
        "case": case,
        "started": started,
        "elapsed_s": elapsed,
        "step_tokens": steps,
        "tool_calls": tools,
        "exit": code,
        "dossier_tokens": count,
        "accepted": False,
        "artifacts": directory.name,
    }


def agents(server, args, record):
    """Run independent agent processes and grade completed tasks outside the timed wave."""
    if args.case == "mixed" and args.clients < 2:
        raise ValueError("Для mixed требуется минимум два клиента")
    if args.case == "vision":
        raise ValueError(
            "Профили стендов текстовые. Для vision используйте prepare/check с VLM."
        )
    if not shutil.which("opencode"):
        raise ValueError("Требуется OpenCode 2.x")
    if args.case in ("audit", "load"):
        subprocess.run(
            [
                os.environ.get("BENCH_PYTHON", sys.executable),
                "-c",
                "import pytest, django, lamb",
            ],
            check=True,
        )
    config = args.out / "opencode.json"
    write_json(config, server.config)
    routes = [(server, config)] * args.clients
    if args.review_port:
        if args.case != "mixed" or not args.stand.startswith("4x-"):
            raise ValueError("Второй сервис предусмотрен для mixed на четырёх GPU")
        background = Server(
            args.stand, args.review_model or args.model, args.window, args.review_port
        )
        if background.base == server.base:
            raise ValueError("У фонового сервиса должен быть отдельный туннель")
        other = args.out / "opencode-review.json"
        write_json(other, background.config)
        routes[1:] = [(background, other)] * (args.clients - 1)
    elif args.review_model:
        raise ValueError("Для отдельной фоновой модели нужен --review-port")
    for wave in range(args.repeat):
        jobs = [
            agent_work(endpoint, args, i, wave, path)
            for i, (endpoint, path) in enumerate(routes)
        ]
        started = time.time()
        with concurrent.futures.ThreadPoolExecutor(args.clients) as pool:
            futures = [pool.submit(run_agent, job, args.timeout) for job in jobs]
            rows = [f.result() for f in futures]
        ended = time.time()
        for row, job in zip(rows, jobs):
            case, work, _, _, _, _, expected, _ = job
            if row["exit"] == 0:
                try:
                    grade(case, work)
                    if (
                        expected
                        and json.loads((work / "result/context.json").read_text())
                        != expected
                    ):
                        raise ValueError("Контрольные коды досье не совпали")
                    row["accepted"] = True
                except Exception as error:
                    row["error"] = str(error)
        record(rows, started, ended, wave=wave)


def summarize(rows, seconds, rate):
    """Summarize task wall time separately for each workload and cache phase."""
    groups = {}
    for row in rows:
        key = (row["case"], row.get("target"), row.get("phase"))
        groups.setdefault(key, []).append(row)
    result = []
    for (case, target, phase), batch in groups.items():
        durations = [row["elapsed_s"] for row in batch]
        accepted = [row["elapsed_s"] for row in batch if row["accepted"]]
        result.append(
            {
                "case": case,
                "target": target,
                "phase": phase,
                "n": len(batch),
                "accepted": len(accepted),
                "accept_rate": len(accepted) / len(batch),
                "p50_attempt_s": percentile(durations, 0.50),
                "p95_attempt_s": percentile(durations, 0.95),
                "p95_accepted_s": percentile(accepted, 0.95),
                "p95_first_visible_s": percentile(
                    [
                        r["first_visible_s"]
                        for r in batch
                        if r.get("first_visible_s") is not None
                    ],
                    0.95,
                ),
            }
        )
    successes = sum(row["accepted"] for row in rows)
    return {
        "groups": result,
        "waves_wall_s": seconds,
        "accepted_per_hour": successes * 3600 / seconds if seconds else None,
        "rental_per_accepted": rate * seconds / (3600 * successes)
        if rate is not None and successes
        else None,
    }


def main():
    """Expose offline preparation and scoring as well as comparable server runs."""
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    for name in ("prepare", "check"):
        cmd = sub.add_parser(name)
        cmd.add_argument("case", choices=CASES)
        cmd.add_argument("work", type=Path)
    for name in ("run", "context"):
        cmd = sub.add_parser(name)
        cmd.add_argument("--stand", required=True, choices=STANDS)
        cmd.add_argument("--model", default="qwen122b-fp8")
        cmd.add_argument("--window", type=int, choices=WINDOWS, default=32768)
        cmd.add_argument("--clients", type=int, choices=(1, 2, 4), default=1)
        cmd.add_argument("--repeat", type=int, default=1)
        cmd.add_argument("--out", type=Path, required=True)
        cmd.add_argument("--hourly-rate", type=float)
        cmd.add_argument("--series", default="vui-pilot")
        if name == "context":
            cmd.add_argument("--lengths", nargs="+", type=int)
        else:
            cmd.add_argument("--case", required=True, choices=(*CASES, "mixed"))
            cmd.add_argument("--timeout", type=int, default=1800)
            cmd.add_argument("--dossier-tokens", type=int)
            cmd.add_argument("--review-port", type=int)
            cmd.add_argument("--review-model")
    args = parser.parse_args()
    digest = snapshot_digest(SNAPSHOT)
    if digest != (SUITE / "snapshot.sha256").read_text().strip():
        raise ValueError("Изменился исходный снимок VUI")
    if args.action == "prepare":
        prepare(args.case, args.work)
        print(args.work.resolve() / "TASK.md")
        return 0
    if args.action == "check":
        grade(args.case, args.work.resolve())
        print("PASS")
        return 0
    if args.repeat < 1 or (
        args.hourly_rate is not None and not 0 <= args.hourly_rate < math.inf
    ):
        parser.error("Нужны repeat >= 1 и неотрицательная конечная ставка")
    args.out = args.out.resolve()
    if args.out.is_relative_to(SUITE.parent):
        parser.error("Результаты должны находиться вне benchmarks")
    args.out.mkdir(parents=True, exist_ok=False)
    metadata = {k: v for k, v in vars(args).items() if k != "out"}
    write_json(
        args.out / "metadata.json",
        dict(metadata, snapshot_sha256=digest, controller_python=sys.version),
    )
    rows, durations = [], []

    def record(batch, start, end, **tags):
        durations.append(end - start)
        with (args.out / "results.jsonl").open("a") as sink:
            for i, row in enumerate(batch):
                entry = {
                    "case": "context",
                    **tags,
                    "client": i,
                    "wave_start_utc_epoch": start,
                    "wave_end_utc_epoch": end,
                    **row,
                }
                rows.append(entry)
                print(json.dumps(entry, ensure_ascii=False), file=sink)
        write_json(
            args.out / "summary.json", summarize(rows, sum(durations), args.hourly_rate)
        )

    try:
        server = Server(args.stand, args.model, args.window)
        if args.action == "context":
            sweep(server, args, record)
        else:
            agents(server, args, record)
    except Exception as error:
        write_json(args.out / "error.json", {"error": str(error)})
        raise
    print(args.out / "summary.json")
    return int(any(not row["accepted"] for row in rows))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
