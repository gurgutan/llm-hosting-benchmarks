# Версии, сборка и публикация образов

Документ описывает реализацию в `.gitlab-ci.yml` и `.bumpversion.toml`.
Pipeline собирает и публикует образы; deployment job в этом репозитории нет.
Production-развёртывание принадлежит внешней платформе.
Контракт запуска и отката со стороны приложения описан в
[руководстве эксплуатации](../deploy/README.md).

## Версия приложения

[VERSION](../VERSION) задаёт `major.minor.patch`, которую CI читает при сборке.
[Bump My Version](../.bumpversion.toml) синхронизирует этот файл, собственный
`current_version`, `backend/pyproject.toml`, runtime-версию
`backend/vui/__init__.py`, `frontend/package.json` и оба вхождения версии
корневого пакета в `frontend/package-lock.json`.
Версия не вычисляется из Conventional Commits и не повышается самим pipeline.

В конфигурации включены создание коммита `Bump version: X → Y` и Git-тега
`vY`. Это Git-тег, а не тег Docker-образа. Автоматическая отправка тега в remote
конфигурацией не включена. Перед изменением версии рабочее дерево должно быть
чистым; повышение выполняет один ответственный за выпуск.

Для установленного Bump My Version предварительный просмотр из корня:

```bash
bump-my-version bump --dry-run --verbose patch
```

Для повышения версии из чистого рабочего дерева:

```bash
make version patch
```

Поддерживаются также `make version minor` и `make version major`. Команда
проверяет аргументы, выполняет dry-run, затем реальный bump. Другие Make-цели
в этом же вызове запрещены. Требуются доступные в PATH `bump-my-version`,
`uv`, `make`, `npm` и установленные зависимости frontend/backend.
Проверено с Bump My Version 1.5.1; runtime-зависимости его не устанавливают.

Синхронизация задана в `pre_commit_hooks` файла `.bumpversion.toml`, поэтому
работает и при прямом `bump-my-version bump patch`. После изменения manifests,
до создания коммита и тега hooks последовательно выполняют:

1. `uv lock --directory backend`;
2. `make openapi`, который строит frontend declarations из документной схемы;
3. добавление `backend/uv.lock`, `docs/generated/openapi.json` и
   `frontend/src/shared/api/schema.d.ts` в тот же release-коммит.

Dry-run не выполняет hooks и не проверяет успешность генерации. Ошибка hook
останавливает выпуск до commit/tag; изменённые файлы остаются в рабочем дереве
и индексе. Перед повтором проверьте `git diff`, `git diff --cached` и теги,
исправьте причину и восстановите исходное состояние незавершённого bump.
Автоматического rollback нет.

После успешного bump выполните `uv lock --directory backend --check` и
`make check`, проверьте diff release-коммита и его тег перед публикацией.
`--frozen` в Dockerfile не доказывает актуальность lock относительно manifest.

Версия `docs/generated/openapi.json` меняется самим Bump My Version; backend не
содержит OpenAPI exporter и не нуждается в документной схеме внутри образа.
Номер `/api/v1` и версия сохранённого workspace
изменяются отдельно при изменении соответствующего контракта.

## Условия запуска GitLab CI

[Pipeline](../.gitlab-ci.yml) содержит одну стадию `build` и две независимые
jobs: `Build and push backend` и `Build and push frontend`.

| Условие | Результат |
| --- | --- |
| Ветка `dev` | Сборка обоих образов, теги с префиксом `dev-`, канал `dev` |
| Ветка равна `CI_DEFAULT_BRANCH` | Сборка обоих образов, версии без префикса, канал `latest` |
| Другая ветка, merge request pipeline или Git tag pipeline | Не допускаются текущими workflow rules |

Если default branch — `dev`, для неё применяется схема `latest`.
Имя default branch берётся из GitLab, оно не зафиксировано как `main`.
Событие запуска отдельно не ограничено: ручной или scheduled pipeline также
должен удовлетворять условию ветки. Отправка одного Git-тега `vX.Y.Z`
не запускает release pipeline.

## Runner и переменные

Нужен runner с тегом `ubuntu-docker`, Docker CLI и доступным Docker daemon с
BuildKit. Pipeline не задаёт job image и сервис Docker-in-Docker: окружение
должен предоставить runner. Нужен доступ к Harbor и реестрам базовых образов
Docker Hub и GHCR, а во время сборки — к npm и Python package registry.

| Переменная / настройка | Назначение |
| --- | --- |
| `HARBOR_ADDRESS` | Адрес registry `host[:port]`, без `https://` и пути |
| `HARBOR_TOKEN` | Секрет для `docker login --password-stdin`; хранить в GitLab CI/CD variables с маскированием |
| `HARBOR_USERNAME` | Имя учётной записи с правом push в целевой проект Harbor |
| `PROJECT_NAME` | Имя целевого проекта в Harbor |
| `SUBGROUP_NAME` | `vui` по умолчанию; часть имени repository |
| `APP_NAME` | Job задаёт `backend` либо `frontend` |

Если token помечен Protected, настройки protected branches должны позволять
его получение обеим публикующим веткам. Наличие runner, secret variables,
branch protection, Harbor permissions и политики неизменяемости тегов
нужно проверять в соответствующих сервисах: YAML их не создаёт.

## Имена и теги образов

Общее имя образа имеет вид `${HARBOR_ADDRESS}/${PROJECT_NAME}/${SUBGROUP_NAME}/<backend|frontend>`.
Для версии `0.1.3` и условного short SHA `abc12345`:

| Назначение | Default branch | `dev`, если она не default |
| --- | --- | --- |
| Канал | `latest` | `dev` |
| Полная версия | `0.1.3` | `dev-0.1.3` |
| Линия minor | `0.1` | `dev-0.1` |
| Коммит | `abc12345` | `dev-abc12345` |

Каждая job один раз выполняет `docker build --pull` с четырьмя тегами,
затем `docker inspect` и четыре `docker push`. VERSION должен содержать
корректный трёхкомпонентный номер; отдельной проверки формата в CI нет.
Тег версии тоже может быть перезаписан следующей сборкой без bump, если Harbor
это разрешает. Даже SHA-тег может получить другой digest при повторной сборке
того же коммита: базовые образы заданы тегами и используется `--pull`.

Публикация двух компонентов и четырёх тегов не атомарна. Перед deployment
проверьте успех **обеих** jobs одного pipeline и сохраните SHA коммита и digest
обоих образов. Для воспроизводимого отката используйте `image@sha256:…`.
Каналы `dev`/`latest` сами по себе не гарантируют согласованную пару компонентов.

## Проверки и границы автоматизации

CI сейчас не запускает Ruff, ty, pytest, Vitest, Playwright, проверку
согласованности версий или deployment smoke. Frontend Dockerfile выполняет
production build (`tsc --noEmit && vite build`), но не тесты. Успешная публикация
образа не означает прохождение `make check` или готовность окружения.

До передачи изменения выполните проверки из
[инструкции разработчика](development.md#проверки-по-типу-изменения),
а для runtime — Compose smoke. Далее проверяют обе build jobs и разворачивают
согласованную пару образов во внешнем deployment-контуре. Автоматические
quality gates, deployment, rollback и GitLab Release в YAML пока отсутствуют.
Подробности анализа: [отчёт от 08.09.2026](reports/dev-version-ci-review-2026-09-08.md).
