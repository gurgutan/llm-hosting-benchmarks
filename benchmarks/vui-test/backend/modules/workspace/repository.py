"""Async atomic PostgreSQL operations for owned workspace configurations."""

from builtins import list as List
from collections.abc import Awaitable
from datetime import UTC, datetime
from typing import NoReturn
from uuid import UUID, uuid4

from lamb.exc import InvalidBodyStructureError
from sqlalchemy import (
    and_,
    delete,
    false,
    func,
    insert,
    literal,
    or_,
    select,
    text,
    true,
    union_all,
    update,
)
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from modules.auth.models import AuthGroup, AuthMembership, AuthUser
from modules.auth.policy import RULES, Action, Permission
from modules.auth.sessions import Actor
from modules.core.models import SavedWorkspace
from modules.search.source_models import SOURCE_MUTATION_LOCK, SearchSource
from modules.workspace.contracts import WorkspaceDocument
from modules.workspace.errors import (
    WorkspaceConflictError,
    WorkspaceForbiddenError,
    WorkspaceMissingError,
    WorkspaceNameConflictError,
    WorkspaceSourceMissingError,
    WorkspaceUnavailableError,
)
from modules.workspace.models import WorkspaceGroupGrant, WorkspaceUserGrant
from modules.workspace.schemas import (
    SavedWorkspaceOutput,
    WorkspaceAccessOutput,
    WorkspaceGrant,
    WorkspaceGrantOutput,
    WorkspacePermissions,
    WorkspaceRecipient,
    WorkspaceSummaryOutput,
)

_WORKSPACE_TITLE_UNIQUE_CONSTRAINTS = {
    "uq_vui_workspaces_title_ci",
    "uq_vui_workspaces_legacy_title_ci",
    "uq_vui_workspaces_owner_title_ci",
}
_ACTIONS = {
    "read": Action.WORKSPACE_READ,
    "edit": Action.WORKSPACE_UPDATE,
    "share": Action.WORKSPACE_SHARE,
    "delete": Action.WORKSPACE_DELETE,
}


class WorkspaceRepository:
    """Store documents through the request-scoped Lamb async session."""

    def __init__(self, db_session: AsyncSession, actor: Actor | None = None) -> None:
        self.db_session = db_session
        self.actor = actor

    def _require(self, action: Action) -> None:
        if (
            self.actor is not None
            and not RULES[action].permissions <= self.actor.permissions
        ):
            raise WorkspaceForbiddenError

    def _scope(self, action: Action):
        """Build the same SQL object condition for reads and mutations."""
        table = SavedWorkspace.__table__.c
        actor = self.actor
        if actor is None:
            return table.owner_id.is_(None)
        if not RULES[action].permissions <= actor.permissions:
            return false()
        owner = table.owner_id == actor.user_id
        if Permission.WORKSPACE_ADMIN in actor.permissions:
            object_access = true()
        elif action in (Action.WORKSPACE_SHARE, Action.WORKSPACE_DELETE):
            object_access = owner
        else:
            levels = (
                ("edit",) if action == Action.WORKSPACE_UPDATE else ("read", "edit")
            )
            direct = (
                select(WorkspaceUserGrant.workspace_id)
                .where(
                    WorkspaceUserGrant.workspace_id == table.id,
                    WorkspaceUserGrant.user_id == actor.user_id,
                    WorkspaceUserGrant.level.in_(levels),
                )
                .exists()
            )
            group = (
                select(WorkspaceGroupGrant.workspace_id)
                .join(
                    AuthMembership,
                    AuthMembership.group_id == WorkspaceGroupGrant.group_id,
                )
                .where(
                    WorkspaceGroupGrant.workspace_id == table.id,
                    AuthMembership.user_id == actor.user_id,
                    WorkspaceGroupGrant.level.in_(levels),
                )
                .exists()
            )
            object_access = or_(owner, direct, group)
        return and_(table.owner_id.is_not(None), object_access)

    def _enabled_columns(self) -> List:
        if self.actor is None:
            return []
        table = SavedWorkspace.__table__.c
        owner_name = (
            select(AuthUser.display_name)
            .where(AuthUser.id == table.owner_id)
            .scalar_subquery()
            .label("owner_name")
        )
        return [table.owner_id, owner_name] + [
            self._scope(action).label(f"can_{name}")
            for name, action in _ACTIONS.items()
        ]

    @staticmethod
    def _with_access(row) -> dict:
        values = dict(row)
        if "owner_id" in values:
            values["access"] = WorkspacePermissions(
                **{name: values.pop(f"can_{name}") for name in _ACTIONS}
            )
        return values

    async def ready(self) -> bool:
        """Check connectivity and the required migrated table."""
        table = SavedWorkspace.__table__.c
        await self._database(self.db_session.execute(select(table.id).limit(1)))
        return True

    async def list(self) -> List[WorkspaceSummaryOutput]:
        """Return only catalogue entries readable by this actor."""
        self._require(Action.WORKSPACE_READ)
        table = SavedWorkspace.__table__.c
        statement = (
            select(
                table.id,
                table.revision,
                table.created_at,
                table.updated_at,
                table.workspace["title"].astext.label("title"),
                table.workspace["sourceId"].astext.label("source_id"),
                *self._enabled_columns(),
            )
            .where(self._scope(Action.WORKSPACE_READ))
            .order_by(table.updated_at.desc(), table.id)
        )
        rows = (await self._database(self.db_session.execute(statement))).mappings()
        return [
            WorkspaceSummaryOutput.model_validate(self._with_access(row))
            for row in rows
        ]

    async def _read(self, identifier: UUID, action: Action) -> SavedWorkspaceOutput:
        table = SavedWorkspace.__table__.c
        statement = select(
            table.id,
            table.revision,
            table.created_at,
            table.updated_at,
            table.workspace,
            *self._enabled_columns(),
        ).where(table.id == identifier, self._scope(action))
        row = (
            (await self._database(self.db_session.execute(statement)))
            .mappings()
            .one_or_none()
        )
        if row is None:
            raise WorkspaceMissingError
        return SavedWorkspaceOutput.model_validate(self._with_access(row))

    async def get(self, identifier: UUID) -> SavedWorkspaceOutput:
        """Load a configuration only within the actor's readable scope."""
        self._require(Action.WORKSPACE_READ)
        return await self._read(identifier, Action.WORKSPACE_READ)

    async def _lock_sources(self) -> None:
        if self.actor is not None:
            await self._database(
                self.db_session.execute(
                    text("SELECT pg_advisory_xact_lock(:key)"),
                    {"key": SOURCE_MUTATION_LOCK},
                )
            )

    async def _require_source(self, source_id: str) -> None:
        if self.actor is None:
            return
        found = (
            await self._database(
                self.db_session.execute(
                    select(SearchSource.id).where(
                        SearchSource.id == source_id, SearchSource.deleted.is_(False)
                    )
                )
            )
        ).scalar_one_or_none()
        if found is None:
            raise WorkspaceSourceMissingError

    async def create(self, workspace: WorkspaceDocument) -> SavedWorkspaceOutput:
        """Create a private workspace owned by the actor, or a legacy entry."""
        self._require(Action.WORKSPACE_CREATE)
        await self._lock_sources()
        await self._require_source(workspace.sourceId)
        owner_id = self.actor.user_id if self.actor else None
        await self._ensure_unique_title(workspace, owner_id)
        now = datetime.now(UTC)
        row = SavedWorkspace(
            id=uuid4(),
            revision=1,
            created_at=now,
            updated_at=now,
            workspace=workspace.model_dump(mode="json", exclude_unset=True),
            owner_id=owner_id,
        )
        self.db_session.add(row)
        await self._database(self.db_session.flush())
        if self.actor:
            result = SavedWorkspaceOutput(
                id=row.id,
                revision=row.revision,
                created_at=row.created_at,
                updated_at=row.updated_at,
                workspace=workspace,
                owner_id=owner_id,
                owner_name=self.actor.display_name,
                access=WorkspacePermissions(
                    **{
                        name: RULES[action].permissions <= self.actor.permissions
                        for name, action in _ACTIONS.items()
                    }
                ),
            )
        else:
            result = SavedWorkspaceOutput(
                id=row.id,
                revision=row.revision,
                created_at=row.created_at,
                updated_at=row.updated_at,
                workspace=workspace,
            )
        await self._database(self.db_session.commit())
        return result

    async def update(
        self, identifier: UUID, revision: int, workspace: WorkspaceDocument
    ) -> SavedWorkspaceOutput:
        """Replace a document only within the actor's edit scope and revision."""
        self._require(Action.WORKSPACE_UPDATE)
        await self._lock_sources()
        table = SavedWorkspace.__table__.c
        current = (
            await self._database(
                self.db_session.execute(
                    select(
                        table.owner_id,
                        table.workspace["sourceId"].astext.label("source_id"),
                    ).where(
                        table.id == identifier,
                        table.revision == revision,
                        self._scope(Action.WORKSPACE_UPDATE),
                    )
                )
            )
        ).one_or_none()
        if current is None:
            await self._raise_write_failure(identifier, Action.WORKSPACE_UPDATE)
        if current.source_id != workspace.sourceId:
            await self._require_source(workspace.sourceId)
        await self._ensure_unique_title(workspace, current.owner_id, exclude=identifier)
        statement = (
            update(SavedWorkspace)
            .where(
                table.id == identifier,
                table.revision == revision,
                self._scope(Action.WORKSPACE_UPDATE),
            )
            .values(
                revision=revision + 1,
                updated_at=datetime.now(UTC),
                workspace=workspace.model_dump(mode="json", exclude_unset=True),
            )
            .returning(table.id)
        )
        if (
            await self._database(self.db_session.execute(statement))
        ).scalar_one_or_none() is None:
            await self._raise_write_failure(identifier, Action.WORKSPACE_UPDATE)
        result = await self._read(identifier, Action.WORKSPACE_UPDATE)
        await self._database(self.db_session.commit())
        return result

    async def _ensure_unique_title(
        self,
        workspace: WorkspaceDocument,
        owner_id: UUID | None,
        exclude: UUID | None = None,
    ) -> None:
        """Reject a normalized title in the original owner's namespace."""
        table = SavedWorkspace.__table__.c
        owner = (
            table.owner_id.is_(None) if owner_id is None else table.owner_id == owner_id
        )
        statement = (
            select(table.id)
            .where(
                owner,
                func.lower(func.btrim(table.workspace["title"].astext))
                == func.lower(func.btrim(workspace.title)),
            )
            .limit(1)
        )
        if exclude is not None:
            statement = statement.where(table.id != exclude)
        if (
            await self._database(self.db_session.execute(statement))
        ).scalar_one_or_none() is not None:
            raise WorkspaceNameConflictError

    async def delete(self, identifier: UUID, revision: int) -> None:
        """Delete only an owner-authorized observed revision."""
        self._require(Action.WORKSPACE_DELETE)
        table = SavedWorkspace.__table__.c
        statement = (
            delete(SavedWorkspace)
            .where(
                table.id == identifier,
                table.revision == revision,
                self._scope(Action.WORKSPACE_DELETE),
            )
            .returning(table.id)
        )
        if (
            await self._database(self.db_session.execute(statement))
        ).scalar_one_or_none() is None:
            await self._raise_write_failure(identifier, Action.WORKSPACE_DELETE)
        await self._database(self.db_session.commit())

    async def _access_state(self, identifier: UUID, *, lock: bool = False):
        self._require(Action.WORKSPACE_SHARE)
        table = SavedWorkspace.__table__.c
        statement = select(table.owner_id, table.revision).where(
            table.id == identifier, self._scope(Action.WORKSPACE_SHARE)
        )
        if lock:
            statement = statement.with_for_update()
        row = (await self._database(self.db_session.execute(statement))).one_or_none()
        if row is None:
            raise WorkspaceMissingError
        return row

    async def get_access(self, identifier: UUID) -> WorkspaceAccessOutput:
        """Read owner and assignments consistently for an authorized sharer."""
        if self.actor is None:
            raise WorkspaceMissingError
        state = await self._access_state(identifier, lock=True)
        users = (
            await self._database(
                self.db_session.execute(
                    select(
                        WorkspaceUserGrant.user_id,
                        WorkspaceUserGrant.level,
                        AuthUser.display_name,
                        AuthUser.provider,
                    )
                    .join(AuthUser, AuthUser.id == WorkspaceUserGrant.user_id)
                    .where(WorkspaceUserGrant.workspace_id == identifier)
                )
            )
        ).all()
        groups = (
            await self._database(
                self.db_session.execute(
                    select(
                        WorkspaceGroupGrant.group_id,
                        WorkspaceGroupGrant.level,
                        AuthGroup.name,
                        AuthGroup.provider,
                    )
                    .join(AuthGroup, AuthGroup.id == WorkspaceGroupGrant.group_id)
                    .where(WorkspaceGroupGrant.workspace_id == identifier)
                )
            )
        ).all()
        grants = [
            WorkspaceGrantOutput(
                type=kind, id=row[0], level=row[1], name=row[2], provider=row[3]
            )
            for kind, rows in (("user", users), ("group", groups))
            for row in rows
        ]
        grants.sort(
            key=lambda grant: (grant.type, grant.name.casefold(), str(grant.id))
        )
        return WorkspaceAccessOutput(
            owner_id=state.owner_id, revision=state.revision, grants=grants
        )

    async def _validate_grants(self, grants: List[WorkspaceGrant]) -> None:
        for kind, model in (("user", AuthUser), ("group", AuthGroup)):
            ids = {grant.id for grant in grants if grant.type == kind}
            if ids:
                found = set(
                    (
                        await self._database(
                            self.db_session.execute(
                                select(model.id).where(model.id.in_(ids))
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                if found != ids:
                    raise InvalidBodyStructureError

    async def replace_access(
        self, identifier: UUID, revision: int, grants: List[WorkspaceGrant]
    ) -> WorkspaceAccessOutput:
        """Replace assignments and advance the document's shared revision atomically."""
        if self.actor is None:
            raise WorkspaceMissingError
        state = await self._access_state(identifier, lock=True)
        if state.revision != revision:
            raise WorkspaceConflictError
        await self._validate_grants(grants)
        table = SavedWorkspace.__table__.c
        statement = (
            update(SavedWorkspace)
            .where(
                table.id == identifier,
                table.revision == revision,
                self._scope(Action.WORKSPACE_SHARE),
            )
            .values(revision=revision + 1, updated_at=datetime.now(UTC))
            .returning(table.id)
        )
        if (
            await self._database(self.db_session.execute(statement))
        ).scalar_one_or_none() is None:
            await self._raise_write_failure(identifier, Action.WORKSPACE_SHARE)
        for model, key, kind in (
            (WorkspaceUserGrant, "user_id", "user"),
            (WorkspaceGroupGrant, "group_id", "group"),
        ):
            await self._database(
                self.db_session.execute(
                    delete(model).where(model.workspace_id == identifier)
                )
            )
            values = [
                {"workspace_id": identifier, key: grant.id, "level": grant.level}
                for grant in grants
                if grant.type == kind
            ]
            if values:
                await self._database(self.db_session.execute(insert(model), values))
        result = await self.get_access(identifier)
        await self._database(self.db_session.commit())
        return result

    async def recipients(
        self, identifier: UUID, query: str
    ) -> List[WorkspaceRecipient]:
        """Find at most 20 known users or groups for an authorized sharer."""
        if self.actor is None:
            raise WorkspaceMissingError
        await self._access_state(identifier)
        if not query:
            return []
        users = select(
            AuthUser.id.label("id"),
            AuthUser.display_name.label("name"),
            AuthUser.provider.label("provider"),
            literal("user").label("type"),
        ).where(
            AuthUser.is_active.is_(True),
            or_(
                AuthUser.display_name.icontains(query, autoescape=True),
                AuthUser.login.icontains(query, autoescape=True),
            ),
        )
        groups = select(
            AuthGroup.id.label("id"),
            AuthGroup.name.label("name"),
            AuthGroup.provider.label("provider"),
            literal("group").label("type"),
        ).where(AuthGroup.name.icontains(query, autoescape=True))
        candidates = union_all(users, groups).subquery()
        rows = (
            await self._database(
                self.db_session.execute(
                    select(candidates)
                    .order_by(
                        func.lower(candidates.c.name),
                        candidates.c.type,
                        candidates.c.id,
                    )
                    .limit(20)
                )
            )
        ).mappings()
        return [WorkspaceRecipient.model_validate(dict(row)) for row in rows]

    async def _raise_write_failure(self, identifier: UUID, action: Action) -> NoReturn:
        table = SavedWorkspace.__table__.c
        found = (
            await self._database(
                self.db_session.execute(
                    select(table.id).where(table.id == identifier, self._scope(action))
                )
            )
        ).scalar_one_or_none()
        if found is None:
            raise WorkspaceMissingError
        raise WorkspaceConflictError

    async def _database[T](self, operation: Awaitable[T]) -> T:
        """Translate SQLAlchemy failures at the persistence boundary."""
        try:
            return await operation
        except IntegrityError as error:
            await self.db_session.rollback()
            if self._is_name_conflict(error):
                raise WorkspaceNameConflictError from None
            raise WorkspaceUnavailableError from None
        except SQLAlchemyError:
            raise WorkspaceUnavailableError from None

    @staticmethod
    def _is_name_conflict(error: IntegrityError) -> bool:
        original = getattr(error, "orig", None)
        while original is not None:
            diagnostic = getattr(original, "diag", None)
            constraint_name = getattr(original, "constraint_name", None)
            if (
                constraint_name or getattr(diagnostic, "constraint_name", None)
            ) in _WORKSPACE_TITLE_UNIQUE_CONSTRAINTS:
                return True
            original = original.__cause__
        return False
