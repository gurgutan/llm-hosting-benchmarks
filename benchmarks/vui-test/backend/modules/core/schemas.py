"""Public response models for core runtime endpoints."""

from pydantic import BaseModel, ConfigDict


class BuildVersionOutput(BaseModel):
    """Expose the release version of the running backend component."""

    model_config = ConfigDict(extra="forbid")

    backend_version: str
