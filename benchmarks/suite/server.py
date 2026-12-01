"""Resolve a project profile and check the actual endpoint before measuring."""

import json
import os
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from fixtures import SUITE

CONFIGS = SUITE.parents[1] / "configs"
STANDS = sorted(p.name for p in CONFIGS.glob("*") if (p / "opencode.jsonc").is_file())
WINDOWS = (32768, 262144)
RESERVE = 4096


class Server:
    """One local SSH tunnel, one active model and one verified context window."""

    def __init__(self, stand, model, window, port=None):
        self.config = json.loads((CONFIGS / stand / "opencode.jsonc").read_text())
        (provider,) = self.config["providers"]
        item = self.config["providers"][provider]
        if model not in item["models"]:
            raise ValueError(f"{stand}: недоступен профиль {model}")
        self.model = model
        self.window = window
        self.model_id = f"{provider}/{model}"
        self.config["model"] = self.model_id
        for spec in item["models"].values():
            spec["limit"]["context"] = window
        if port is not None:
            if not 1 <= port <= 65535:
                raise ValueError("Недопустимый порт локального туннеля")
            item["settings"]["baseURL"] = f"http://127.0.0.1:{port}/v1"
        self.base = item["settings"]["baseURL"].removesuffix("/v1")
        self.key = os.environ["VLLM_API_KEY"]
        matching = [m for m in self.json("/v1/models")["data"] if m["id"] == model]
        if len(matching) != 1 or matching[0].get("max_model_len") != window:
            raise ValueError(
                f"Активная модель и окно должны совпасть: {model}, {window}"
            )

    def open(self, path, payload=None):
        """Open an authenticated request to the configured endpoint."""
        req = Request(
            self.base + path,
            data=None if payload is None else json.dumps(payload).encode(),
            headers={
                "Authorization": f"Bearer {self.key}",
                "Content-Type": "application/json",
            },
        )
        try:
            return urlopen(req, timeout=600)
        except HTTPError as error:
            with error:
                details = error.read(2048).decode(errors="replace")
            error.msg = f"{path}: {details or error.reason}"
            raise

    def json(self, path, payload=None):
        """Read a single JSON response."""
        with self.open(path, payload) as response:
            return json.load(response)
