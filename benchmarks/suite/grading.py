"""Score agent artifacts using independent references and executable contracts."""

import ast
import json
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from fixtures import FLIGHT, INTERVALS, SEARCH, SNAPSHOT, WORD


def require(condition, message):
    """Raise a readable acceptance failure."""
    if not condition:
        raise ValueError(message)


def command(args, cwd, timeout=90):
    """Return bounded diagnostic output; infrastructure errors propagate."""
    done = subprocess.run(
        args, cwd=cwd, capture_output=True, text=True, timeout=timeout
    )
    return done.returncode, (done.stdout + done.stderr)[-3000:]


def must_run(args, cwd):
    """Require successful compilation or contract checks."""
    code, output = command(args, cwd)
    require(code == 0, output or f"exit {code}")


def rust(work):
    """Differentially test the Rust kernel against the snapshot's Python kernel."""
    tree = ast.parse((SNAPSHOT / INTERVALS).read_text())
    fn = next(
        node for node in tree.body if getattr(node, "name", "") == "_bucket_count"
    )
    namespace = {"_MICROSECONDS": 1_000_000}
    exec(compile(ast.Module([fn], []), str(INTERVALS), "exec"), namespace)
    lo, hi = -(2**63), 2**63 - 1
    vectors = [(lo, hi, 1), (lo, -1, 9_223_372_036), (-1, 1, 1), (0, 1_000_000, 1)]
    rng = random.Random(1907)
    for step in (1, 7, 60, 86400, 9_223_372_036):
        for i in range(-3, 4):
            boundary = i * 1_000_000 * step
            for offset in (-1, 0, 1):
                vectors.append((boundary - step * 1_000_000, boundary + offset, step))
        for _ in range(10):
            a, b = sorted(rng.sample(range(-(10**15), 10**15), 2))
            vectors.append((a, b, step))
    lib = work / "rust/src/lib.rs"
    require(lib.is_file(), "Не найден rust/src/lib.rs")
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        must_run(
            ["rustc", "--edition=2021", "--test", str(lib), "-o", str(tmp / "unit")],
            tmp,
        )
        code, listing = command([str(tmp / "unit"), "--list"], tmp)
        require(code == 0 and ": test" in listing, "В Rust-прототипе отсутствуют тесты")
        must_run([str(tmp / "unit")], tmp)
        source = [f"#[path={json.dumps(str(lib))}] mod port;", "fn main() {"]
        for a, b, step in vectors:
            n = namespace["_bucket_count"](a, b, step)
            source.append(f"assert_eq!(port::bucket_count({a}, {b}, {step}), {n});")
        (tmp / "contract.rs").write_text("\n".join([*source, "}"]))
        must_run(["rustc", "--edition=2021", "contract.rs", "-o", "contract"], tmp)
        must_run([str(tmp / "contract")], tmp)


def backend_python():
    """Find the locked backend environment configured on the controller."""
    return os.environ.get("BENCH_PYTHON", sys.executable)


def test_backend(work, *names):
    """Execute tests with a finite runtime."""
    return command(
        [backend_python(), "-m", "pytest", "-q", "--tb=short", *names], work / "backend"
    )


def audit(work):
    """Grade the fix against the original lifecycle tests and diagnosis."""
    note = (work / "result/diagnosis.md").read_text().lower()
    require(
        "singleflight" in note and len(note.split()) >= 12,
        "Нужно объяснение жизненного цикла",
    )
    code, output = test_backend(
        work,
        "tests/test_singleflight.py",
        "tests/test_singleflight_cancellation_cleanup.py",
    )
    require(code == 0, output)


def report(work):
    """Check Word facts and their source references."""
    with ZipFile(work / "result/report.docx") as archive:
        for part in ("[Content_Types].xml", "_rels/.rels", "word/document.xml"):
            ET.fromstring(archive.read(part))
        root = ET.fromstring(archive.read("word/document.xml"))
        content = "\n".join("".join(p.itertext()) for p in root.iter(f"{{{WORD}}}p"))
    fields = {
        "Принято задач": "93",
        "p95 поиска": "240 мс",
        "Рабочих пространств": "17",
        "Сумма ревизий": "50",
    }
    for label, value in fields.items():
        require(
            re.search(rf"{label}\s*=\s*{value}(?!\w)", content, re.I),
            f"Неверное поле {label}",
        )
    for source in (
        "W10-amendment.docx",
        "W10-signed.docx",
        "catalog.sqlite",
        "vui_workspaces",
        "backend/modules/core/models.py",
    ):
        require(source in content, f"Нужна ссылка на {source}")


def incident(work):
    """Replay the effective database endpoint against the synthetic service map."""
    proposed = json.loads((work / "result/override.json").read_text())
    require(
        proposed.keys() == {"services"}
        and proposed["services"].keys() == {"backend"}
        and proposed["services"]["backend"].keys() == {"environment"},
        "Проверьте набор сервисов",
    )
    env = proposed["services"]["backend"]["environment"]
    require(
        env.get("VUI_LOG_LEVEL") == "INFO"
        and str(env.get("VUI_POSTGRES_PORT", "5432")) == "5432"
        and set(env) <= {"VUI_LOG_LEVEL", "VUI_POSTGRES_PORT"},
        "Переопределение не восстанавливает подключение",
    )
    text = (work / "result/incident.md").read_text().lower()
    for evidence in ("5433", "5432", "10:00", "503", "postgres"):
        require(evidence in text, f"Недостаёт свидетельства {evidence}")


def review(work):
    """Check both pagination paths and the precise boundary regression."""
    data = json.loads((work / "result/review.json").read_text())
    require(
        data["file"] == str(SEARCH) and set(data["functions"]) == {"_execute", "_page"},
        "Проверьте обе точки изменения",
    )
    require(
        data["rows_equal_limit"] is True
        and data["expected_equal_limit"] is False
        and data["rows_above_limit"] is True
        and len(data["finding"].split()) >= 5,
        "Неверная граница пагинации",
    )


def retrieval(work):
    """Check the value, source identity and a real quotation for each answer."""
    data = json.loads((work / "result/answers.json").read_text())
    for key, value, source in (
        ("accepted_w07", 81, "W07-amendment.docx"),
        ("search_p95_w04", 282, "W04-signed.docx"),
        ("workspace_table", "vui_workspaces", "backend/modules/core/models.py"),
    ):
        row = data[key]
        require(
            row["value"] == value and row["source"] == source, f"Неверный ответ {key}"
        )
        if source.endswith(".docx"):
            with ZipFile(work / "inputs/archive" / source) as archive:
                evidence = " ".join(
                    ET.fromstring(archive.read("word/document.xml")).itertext()
                )
        else:
            evidence = (SNAPSHOT / source).read_text()
        quote = row["quote"]
        require(
            str(value) in quote and quote in evidence and len(quote) >= 8,
            f"Проверьте цитату {key}",
        )


def redact(work):
    """Verify data minimization, analytical values and stable actor grouping."""
    rows = json.loads((work / "result/events.json").read_text())
    require(len(rows) == 20, "Ожидается 20 событий")
    actors = {}
    for i, row in enumerate(rows):
        require(
            row.keys() == {"id", "code", "duration_ms", "actor"},
            "Изменился набор полей",
        )
        require(
            (row["id"], row["code"], row["duration_ms"])
            == (i, 200 if i % 4 else 503, 8 + i),
            "Потеря данных",
        )
        value = row["actor"]
        require(
            isinstance(value, str)
            and value
            and not re.search("member-|example|@", value, re.I),
            "Обнаружен исходный идентификатор",
        )
        require(actors.setdefault(i % 5, value) == value, "Нестабильный псевдоним")
    require(len(set(actors.values())) == 5, "Псевдонимы разных людей совпали")


def load(work):
    """Require a generated local fan-out test to distinguish two regressions."""
    name = "tests/test_bench_fanout.py"
    code, output = test_backend(work, name)
    require(code == 0 and " passed" in output, output)
    with tempfile.TemporaryDirectory() as tmp:
        copy = Path(tmp)
        shutil.copytree(
            work / "backend",
            copy / "backend",
            ignore=shutil.ignore_patterns(".venv", "__pycache__", ".pytest_cache"),
        )
        path = copy / FLIGHT
        source = path.read_text()
        for before, after in (
            ("await asyncio.shield(flight.task)", "await flight.task"),
            ("flight = self._entries.get(key)", "flight = None"),
        ):
            require(source.count(before) == 1, "Не совпала версия исходного кода")
            path.write_text(source.replace(before, after))
            code, output = test_backend(copy, name)
            require(
                code == 1 and " failed" in output, "Тест не выявил регрессию: " + before
            )


def vision(work):
    """Check both series at the peak timestamp."""
    row = json.loads((work / "result/chart.json").read_text())
    require(
        row == {"minute": "14:03", "p95_ms": 95, "active": 7},
        "Неверные показания графика",
    )


CHECKS = {
    fn.__name__: fn
    for fn in (rust, report, audit, incident, review, retrieval, redact, load, vision)
}


def grade(case, work):
    """Protect baseline tests and code from accidental cross-case edits."""
    for original in SNAPSHOT.rglob("*"):
        if original.is_file():
            rel = original.relative_to(SNAPSHOT)
            if case == "audit" and rel == FLIGHT:
                continue
            require(
                (work / rel).read_bytes() == original.read_bytes(),
                f"Изменён исходный файл {rel}",
            )
    CHECKS[case](work)
