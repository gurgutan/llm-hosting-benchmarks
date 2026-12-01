"""Build independent agent workspaces from the frozen VUI corpus."""

import difflib
import hashlib
import json
import shutil
import sqlite3
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

SUITE = Path(__file__).resolve().parent
SNAPSHOT = SUITE.parent / "vui-test"
PROMPTS = SUITE / "prompts"
CASES = tuple(sorted(p.stem for p in PROMPTS.glob("*.md")))
FLIGHT = Path("backend/modules/search/singleflight.py")
INTERVALS = Path("backend/modules/search/aggregation/intervals.py")
SEARCH = Path("backend/modules/search/service.py")
WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def snapshot_digest(root: Path) -> str:
    """Hash relative names, executable bits and file contents in stable order."""
    digest = hashlib.sha256()
    for path in sorted(p for p in root.rglob("*") if p.is_file()):
        digest.update(path.relative_to(root).as_posix().encode() + b"\0")
        digest.update(bytes([bool(path.stat().st_mode & 0o111)]))
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def write_json(path, data):
    """Write UTF-8 data with a stable human-readable layout."""
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def write_docx(path, paragraphs):
    """Write a deterministic minimal Word document with ordinary paragraphs."""
    document = ET.Element("w:document", {"xmlns:w": WORD})
    body = ET.SubElement(document, "w:body")
    for paragraph in paragraphs:
        run = ET.SubElement(ET.SubElement(body, "w:p"), "w:r")
        ET.SubElement(run, "w:t").text = paragraph
    ET.SubElement(body, "w:sectPr")
    parts = {
        "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        "word/document.xml": ET.tostring(
            document, encoding="utf-8", xml_declaration=True
        ),
    }
    with ZipFile(path, "w") as archive:
        for name, value in parts.items():
            archive.writestr(ZipInfo(name), value, compress_type=ZIP_DEFLATED)


def reporting(inputs):
    """Produce 10 periods of drafts, signed statements, and corrections."""
    folder = inputs / "archive"
    folder.mkdir()
    references = sorted((SNAPSHOT / "docs/adr").glob("[0-9]*.md"))
    for week in range(1, 11):
        for offset, (kind, delta) in enumerate(
            (("draft", 8), ("signed", 0), ("amendment", 3))
        ):
            name = f"W{week:02}-{kind}.docx"
            facts = [
                f"Отчёт службы поиска VUI. Период W{week:02}.",
                f"Регистрационный номер {name.removesuffix('.docx')}.",
            ]
            if kind == "amendment":
                facts += [
                    f"Утверждённая поправка к W{week:02}-signed.",
                    f"Принято задач после сверки: {50 + 4 * week + delta}.",
                    "Прочие показатели подписанного акта остаются в силе.",
                ]
            else:
                facts += [
                    "Статус: " + ("проект" if kind == "draft" else "подписан"),
                    f"Принято задач: {50 + 4 * week + delta}.",
                    f"p95 времени поиска: {310 - 7 * week + delta} мс.",
                    "Выборка включает запросы команды сопровождения за отчётный период.",
                ]
            appendix = []
            for index in range(4):
                source = references[(3 * week + offset + index * 7) % len(references)]
                appendix.extend(
                    [f"Выдержка из {source.name}", *source.read_text().split("\n\n")]
                )
            pivot = len(appendix) // 2
            write_docx(
                folder / name,
                facts[:2] + appendix[:pivot] + facts[2:] + appendix[pivot:],
            )
    with sqlite3.connect(inputs / "catalog.sqlite") as db:
        db.execute(
            "CREATE TABLE vui_workspaces(id TEXT PRIMARY KEY, revision INTEGER, workspace TEXT)"
        )
        db.executemany(
            "INSERT INTO vui_workspaces VALUES (?, ?, ?)",
            [
                (f"workspace-{i:02}", 1 + i % 5, json.dumps({"name": f"W-{i:02}"}))
                for i in range(1, 18)
            ],
        )


def search_index(inputs):
    """Build an offline paragraph index over the DOCX archive and VUI sources."""
    with sqlite3.connect(inputs / "evidence.sqlite") as db:
        db.execute("CREATE VIRTUAL TABLE fragments USING fts5(source, body)")
        for path in sorted((inputs / "archive").glob("*.docx")):
            with ZipFile(path) as archive:
                root = ET.fromstring(archive.read("word/document.xml"))
                paragraphs = ("".join(p.itertext()) for p in root.iter(f"{{{WORD}}}p"))
                db.executemany(
                    "INSERT INTO fragments VALUES (?, ?)",
                    ((path.name, p) for p in paragraphs),
                )
        for source in sorted((SNAPSHOT / "backend/modules").rglob("*.py")):
            name = source.relative_to(SNAPSHOT).as_posix()
            db.executemany(
                "INSERT INTO fragments VALUES (?, ?)",
                ((name, p) for p in source.read_text().split("\n\n") if p.strip()),
            )


def seed(case, work):
    """Apply case-specific inputs only to a disposable copy."""
    inputs = work / "inputs"
    inputs.mkdir()
    (work / "result").mkdir()
    if case in {"report", "retrieval"}:
        reporting(inputs)
        if case == "retrieval":
            search_index(inputs)
    elif case == "audit":
        path = work / FLIGHT
        text = path.read_text()
        assert text.count("await asyncio.shield(flight.task)") == 1
        path.write_text(
            text.replace("await asyncio.shield(flight.task)", "await flight.task")
        )
    elif case == "review":
        original = (work / SEARCH).read_text()
        changed = original.replace(
            "has_next=len(logs) > request.limit", "has_next=len(logs) >= request.limit"
        )
        assert original.count("has_next=len(logs) > request.limit") == 2
        diff = difflib.unified_diff(
            original.splitlines(True),
            changed.splitlines(True),
            f"a/{SEARCH}",
            f"b/{SEARCH}",
        )
        (inputs / "candidate.diff").write_text("".join(diff))
    elif case == "incident":
        write_json(
            inputs / "override.json",
            {
                "services": {
                    "backend": {
                        "environment": {
                            "VUI_POSTGRES_PORT": "5433",
                            "VUI_LOG_LEVEL": "INFO",
                        }
                    }
                }
            },
        )
        (inputs / "events.log").write_text(
            "09:59:58 healthy GET /api/v1/workspaces 200 duration_ms=18\n"
            "10:00:00 rollout applied inputs/override.json to deploy/compose.yaml\n"
            "10:00:02 postgres ready listen=5432 network=application\n"
            "10:00:05 backend db_connect host=postgres port=5433 result=connection_refused\n"
            "10:00:06 frontend GET /api/v1/workspaces 503 duration_ms=1001\n"
            "10:00:07 victorialogs upstream health=ready duration_ms=12\n"
        )
    elif case == "redact":
        events = [
            {
                "id": i,
                "code": 200 if i % 4 else 503,
                "duration_ms": 8 + i,
                "actor": f"member-{i % 5}@example.test",
                "ticket": f"EXAMPLE-{i:04}",
                "message": f"Обратился member-{i % 5}@example.test по EXAMPLE-{i:04}",
            }
            for i in range(20)
        ]
        write_json(inputs / "events.json", events)
    elif case == "vision":
        shutil.copyfile(SUITE / "dashboard.png", inputs / "dashboard.png")


def prepare(case, work):
    """Refuse overwrites and recursive copies."""
    work = work.resolve()
    if work.is_relative_to(SUITE.parent) or work.exists():
        raise ValueError(f"Нужен новый каталог вне benchmarks: {work}")
    shutil.copytree(SNAPSHOT, work)
    seed(case, work)
    prompt = (PROMPTS / f"{case}.md").read_text()
    (work / "TASK.md").write_text(prompt)
    return prompt
