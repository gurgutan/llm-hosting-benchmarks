"""Measure contextual recall, first visible output, and cached multi-client replay."""

import concurrent.futures
import hashlib
import json
import time
from urllib.error import HTTPError

from fixtures import SNAPSHOT
from server import RESERVE

LENGTHS = {32768: (4096, 28672), 262144: (4096, 28672, 32768, 96000, 196608, 258048)}


def corpus():
    """Use distinct project texts before recycling the corpus at larger windows."""
    blocks = []
    for folder, extensions in (
        ("backend/modules", {".py"}),
        ("frontend/src", {".ts", ".tsx"}),
        ("specs", {".md"}),
        ("docs/adr", {".md"}),
    ):
        for path in sorted((SNAPSHOT / folder).rglob("*")):
            if path.suffix in extensions:
                blocks.append(
                    f"\n--- {path.relative_to(SNAPSHOT)} ---\n" + path.read_text()
                )
    return "\n".join(blocks)


def messages(text, length, identifier, expected):
    """Place evidence for one synthetic incident at three distant positions."""
    filler = (text * (length // len(text) + 1))[:length]
    mid = length // 2
    return [
        {
            "role": "system",
            "content": identifier
            + " Вы аналитик VUI. Верните только запрошенный JSON-объект.",
        },
        {
            "role": "user",
            "content": f"Синтетический акт. Код первичного замера: {expected['first']}.\n"
            + filler[:mid]
            + f"\nПоправка комиссии. Код проверки: {expected['middle']}.\n"
            + filler[mid:]
            + f"\nЗаключение. Код приёмки: {expected['last']}.\n"
            + "Извлеките коды первичного замера, проверки и приёмки в JSON с ключами first, middle, last.",
        },
    ]


def sized(server, text, target, identifier):
    """Count the rendered chat prompt with the live tokenizer and fit from below."""
    digest = hashlib.sha256(identifier.encode()).hexdigest()
    expected = dict(
        zip(("first", "middle", "last"), (digest[i : i + 10] for i in (0, 10, 20)))
    )
    length, lower, upper = 2048, 0, None
    for _ in range(32):
        turns = messages(text, length, identifier, expected)
        try:
            count = server.json(
                "/tokenize",
                {
                    "model": server.model,
                    "messages": turns,
                    "add_generation_prompt": True,
                },
            )["count"]
        except HTTPError as error:
            reason = str(error).lower()
            error.close()
            if error.code not in (400, 413) or not any(
                word in reason
                for word in ("context", "too long", "too large", "token limit")
            ):
                raise
            upper = length
            length = (lower + upper) // 2
            continue
        if target - 24 <= count <= target:
            return turns, expected, count
        if count > target:
            upper = length
        else:
            lower = length
        if upper is None:
            length += max(16, int((target - count) * length / count * 0.88))
        else:
            length = (lower + upper) // 2
    raise ValueError(f"Не удалось подобрать длину для {target} токенов")


def measure(server, sample):
    """Verify complete SSE delivery and score recall independently of latency."""
    turns, expected, count = sample
    request = {
        "model": server.model,
        "messages": turns,
        "add_generation_prompt": True,
        "temperature": 0,
        "max_tokens": RESERVE,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    first, parts, usage, ended, reason = None, [], {}, False, None
    start = time.perf_counter()
    try:
        with server.open("/v1/chat/completions", request) as response:
            for line in response:
                if not line.startswith(b"data:"):
                    continue
                payload = line[5:].strip()
                if payload == b"[DONE]":
                    ended = True
                    break
                chunk = json.loads(payload)
                if chunk.get("error"):
                    raise ValueError(str(chunk["error"]))
                usage = chunk.get("usage") or usage
                for choice in chunk.get("choices", []):
                    reason = choice.get("finish_reason") or reason
                    content = choice["delta"].get("content")
                    if content:
                        if first is None:
                            first = time.perf_counter() - start
                        parts.append(content)
        raw = "".join(parts).strip()
        if raw.startswith("```"):
            raw = "\n".join(raw.splitlines()[1:-1])
        try:
            answer = json.loads(raw)
        except ValueError:
            answer = None
        return {
            "elapsed_s": time.perf_counter() - start,
            "first_visible_s": first,
            "usage": usage,
            "accepted": ended
            and reason == "stop"
            and usage.get("prompt_tokens") == count
            and answer == expected,
            "finish_reason": reason,
            "answer": raw,
            "input_tokens": count,
            "complete": ended,
        }
    except (OSError, ValueError, KeyError) as error:
        return {
            "accepted": False,
            "error": str(error),
            "elapsed_s": time.perf_counter() - start,
            "input_tokens": count,
        }


def sweep(server, args, record):
    """Run cold-candidate/warm pairs with identical messages for each client."""
    text = corpus()
    for target in args.lengths or LENGTHS[server.window]:
        if target < 256 or target + RESERVE > server.window:
            raise ValueError(f"Длина {target} с резервом {RESERVE} вне окна")
        for wave in range(args.repeat):
            samples = [
                sized(server, text, target, f"{args.series}-{target}-{wave}-{i}")
                for i in range(args.clients)
            ]
            with concurrent.futures.ThreadPoolExecutor(args.clients) as pool:
                for phase in ("first", "repeat"):
                    started = time.time()
                    futures = [
                        pool.submit(measure, server, sample) for sample in samples
                    ]
                    rows = [f.result() for f in futures]
                    record(
                        rows,
                        started,
                        time.time(),
                        target=target,
                        wave=wave,
                        phase=phase,
                    )
