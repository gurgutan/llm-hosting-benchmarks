---
status: superseded by ADR-0025
---

# ADR-0001: FastAPI и SQLModel как основа backend

Заменён [ADR-0025](0025-django-lamb-backend.md). Документ сохранён как история
первоначального решения.

## Контекст

Первоначальный черновик одновременно предлагал Django, внутренний
`lamb-core`, SQLAlchemy и Pydantic, но исключал Django ORM и DRF. Для
ограниченного прототипа это создавало лишние framework boundaries. При этом
MVP потребует явных table models, migrations и доступа к полному SQLAlchemy.

## Решение

- Использовать FastAPI для HTTP transport.
- Использовать SQLModel для простых table/data models MVP.
- Использовать SQLAlchemy 2 для engine, sessions и сложных запросов.
- Выполнять каждое изменение постоянной схемы через Alembic.
- Не использовать Django и `lamb-core`.

В ограниченном прототипе постоянной БД нет, поэтому SQLModel и Alembic
добавляются только с первым persistent capability MVP.

## Последствия

Backend имеет один лёгкий HTTP framework и прямой доступ к typed Pydantic
contracts. Auth и session lifecycle в MVP потребуется реализовать явно.
Прототип не несёт неиспользуемые зависимости SQLModel/Alembic до появления
постоянной схемы.

## Отклонённые варианты

- Django без Django ORM/DRF: framework не даёт достаточной пользы для текущего
  transport-only прототипа.
- Одновременное использование Django и FastAPI: дублирует HTTP lifecycle и
  усложняет deployment.
- Чистый SQLAlchemy без SQLModel: допустим, но создаёт больше дублирования для
  простых моделей MVP без подтверждённой необходимости.
