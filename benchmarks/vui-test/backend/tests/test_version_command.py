"""Verify release command validation and atomic release artifacts."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GENERATED = (
    "backend/uv.lock",
    "docs/generated/openapi.json",
    "frontend/src/shared/api/schema.d.ts",
)
VERSIONED = (*GENERATED, "backend/vui/__init__.py")


def run(directory, *args, env=None):
    """Run a release command in an isolated directory."""
    return subprocess.run(
        args, cwd=directory, env=env, text=True, capture_output=True, check=False
    )


def executable(path, body):
    """Create a deterministic shell executable."""
    path.write_text(f"#!/bin/sh\nset -eu\n{body}\n")
    path.chmod(0o755)


@pytest.fixture
def command_workspace(tmp_path):
    shutil.copy(ROOT / "Makefile", tmp_path / "Makefile")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    executable(bin_dir / "bump-my-version", 'printf "%s\\n" "$*" >> calls')
    return tmp_path, {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}"}


@pytest.mark.parametrize(
    "goals",
    [
        ("version",),
        ("version", "wrong"),
        ("patch", "version"),
        ("version", "patch", "help"),
        ("version", "patch", "minor"),
    ],
)
def test_rejects_invalid_version_goals(command_workspace, goals):
    directory, env = command_workspace
    result = run(directory, "make", *goals, env=env)
    assert result.returncode != 0
    assert "Usage: make version patch|minor|major" in result.stderr
    assert not (directory / "calls").exists()


@pytest.mark.parametrize("part", ["patch", "minor", "major"])
def test_parallel_make_bumps_once_after_dry_run(command_workspace, part):
    directory, env = command_workspace
    result = run(directory, "make", "-j4", "version", part, env=env)
    assert result.returncode == 0, result.stderr
    assert (directory / "calls").read_text().splitlines() == [
        f"bump --dry-run --verbose {part}",
        f"bump {part}",
    ]


def test_default_goal_remains_help(command_workspace):
    directory, env = command_workspace
    result = run(directory, "make", env=env)
    assert result.returncode == 0, result.stderr
    assert "make version patch" in result.stdout
    assert not (directory / "calls").exists()


def copy_release_files(tmp_path):
    """Copy the real release inputs without sharing repository Git state."""
    for name in (
        "Makefile",
        ".bumpversion.toml",
        "VERSION",
        "backend/pyproject.toml",
        "backend/vui/__init__.py",
        "frontend/package.json",
        "frontend/package-lock.json",
        *GENERATED,
    ):
        target = tmp_path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / name, target)


def initialize_git(tmp_path, env):
    """Initialize a disposable repository with a baseline commit."""
    for args in (
        ("init",),
        ("config", "user.name", "Release Test"),
        ("config", "user.email", "release@example.invalid"),
        ("config", "commit.gpgsign", "false"),
        ("add", "."),
        ("commit", "-m", "Initial fixture"),
    ):
        result = run(tmp_path, "git", *args, env=env)
        assert result.returncode == 0, result.stderr


@pytest.fixture
def release_workspace(tmp_path):
    bump = shutil.which("bump-my-version")
    if bump is None:
        pytest.skip("bump-my-version is an optional release tool")
    copy_release_files(tmp_path)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    executable(
        bin_dir / "uv",
        'test "${FAIL_HOOK:-0}" != 1\n'
        'if [ "$1" = lock ]; then cat VERSION > backend/uv.lock; '
        "else cat VERSION > docs/generated/openapi.json; fi",
    )
    executable(bin_dir / "npm", "cat VERSION > frontend/src/shared/api/schema.d.ts")
    env = {
        **os.environ,
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_NOSYSTEM": "1",
    }
    initialize_git(tmp_path, env)
    return tmp_path, env, bump


def test_dry_run_does_not_mutate_files_or_run_hooks(release_workspace):
    directory, env, bump = release_workspace
    before = {
        p.relative_to(directory): p.read_bytes()
        for p in directory.rglob("*")
        if p.is_file() and ".git" not in p.parts
    }
    result = run(
        directory,
        bump,
        "bump",
        "--dry-run",
        "--verbose",
        "patch",
        env={**env, "FAIL_HOOK": "1"},
    )
    assert result.returncode == 0, result.stderr
    assert all((directory / name).read_bytes() == data for name, data in before.items())
    assert run(directory, "git", "status", "--porcelain", env=env).stdout == ""
    assert run(directory, "git", "tag", env=env).stdout == ""


def test_release_commit_and_tag_include_generated_artifacts(release_workspace):
    directory, env, _ = release_workspace
    result = run(directory, "make", "-j4", "version", "patch", env=env)
    assert result.returncode == 0, result.stdout + result.stderr
    version = (directory / "VERSION").read_text().strip()
    for name in VERSIONED:
        committed = run(directory, "git", "show", f"v{version}:{name}", env=env)
        assert committed.returncode == 0, committed.stderr
        if name == "docs/generated/openapi.json":
            assert f'"version": "{version}"' in committed.stdout
        elif name == "backend/vui/__init__.py":
            assert f'__version__ = "{version}"' in committed.stdout
        else:
            assert committed.stdout.strip() == version
    assert run(directory, "git", "status", "--porcelain", env=env).stdout == ""
    assert run(directory, "git", "rev-list", "--count", "HEAD", env=env).stdout == "2\n"


def test_failing_hook_does_not_create_commit_or_tag(release_workspace):
    directory, env, bump = release_workspace
    result = run(directory, bump, "bump", "patch", env={**env, "FAIL_HOOK": "1"})
    assert result.returncode != 0
    assert run(directory, "git", "rev-list", "--count", "HEAD", env=env).stdout == "1\n"
    assert run(directory, "git", "tag", env=env).stdout == ""
