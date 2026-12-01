# Проверка пилота REQ-56

[Требование](spec.md), [план](plan.md), [задачи и результаты](tasks.md).

## Предпосылки

Из корня репозитория нужны `uvx`, Git, Python >=3.11, Bash и установленный
Codex CLI. Для штатных проверок приложения нужна существующая среда из
[руководства разработки](../../docs/development.md).
Первый запуск закреплённого CLI требует доступа к официальному GitHub
и источникам Python-зависимостей.

## Версия и интеграция

```bash
uvx --from git+https://github.com/github/spec-kit.git@34a0d388eac671d656eb05b125ad3ed6056168ed specify version
uvx --from git+https://github.com/github/spec-kit.git@34a0d388eac671d656eb05b125ad3ed6056168ed specify integration status --json
```

Ожидается версия 1.3.0, default integration `codex`, отсутствие missing или
modified managed files. В проектной настройке events равны false.
Проверка не запускает `codex exec` и не требует нового API-вызова.

## Выбор комплекта и штатные scripts

```bash
SPECIFY_FEATURE_DIRECTORY=specs/056-spec-kit-adoption bash .specify/scripts/bash/check-prerequisites.sh --json --paths-only
SPECIFY_FEATURE_DIRECTORY=specs/056-spec-kit-adoption bash .specify/scripts/bash/check-prerequisites.sh --json --require-tasks --include-tasks
```

`FEATURE_DIR` должен указывать на REQ-56, а в списке доступных документов
есть `tasks.md`. Git-ветка отдельно проверяется через `git branch --show-current`;
поле `BRANCH` native scripts без Git extension обозначает комплект.

После явного выбора штатный script сохраняет локальный selector; он
игнорируется Git. В другом checkout или новом рабочем контуре выбор
нужно повторить, не полагаясь на имя ветки.

## Проверка сохранности при повторном setup

```bash
sha256sum specs/056-spec-kit-adoption/{spec,plan,tasks}.md
SPECIFY_FEATURE_DIRECTORY=specs/056-spec-kit-adoption bash .specify/scripts/bash/setup-plan.sh --json
sha256sum specs/056-spec-kit-adoption/{spec,plan,tasks}.md
```

Хеши совпадают; setup сообщает о существующем плане и сохраняет его.
Forced init для этой проверки не запускается.

## Resolver и синтаксис

```bash
bash .specify/scripts/bash/resolve-template.sh constitution-template --json
bash .specify/scripts/bash/resolve-template.sh spec-template --json
bash .specify/scripts/bash/resolve-template.sh plan-template --json
bash .specify/scripts/bash/resolve-template.sh tasks-template --json
bash -n .specify/scripts/bash/common.sh
bash -n .specify/scripts/bash/create-new-feature.sh
bash -n .specify/scripts/bash/setup-plan.sh
bash -n .specify/scripts/bash/setup-tasks.sh
bash -n .specify/scripts/bash/check-prerequisites.sh
bash -n .specify/scripts/bash/resolve-template.sh
```

Каждый resolver возвращает непустой JSON template. Проверки синтаксиса
завершаются с кодом 0. Legacy-helper `create-new-feature.sh` здесь только
проверяется на синтаксис; новые комплекты создаются через core
`$speckit-specify`, без включения Git extension.

## Документы и границы

1. Из `AGENTS.md` и `CONTRIBUTING.md` открыть constitution,
   [инструкцию SDD](../../docs/spec-kit.md) и [каталог комплектов](../index.md).
2. Убедиться, что `docs/specs/index.md` и индексы `docs/exec-plans/`
   объявлены legacy, запрещают новые требования/планы/задачи и
   направляют в `specs/`. Локальные AGENTS повторяют границу для агента.
3. Проверить `REQ-56` и каталог `056-spec-kit-adoption`; следующий номер —
   057. Не создавать пробное REQ-57 ради проверки счётчика.
4. Проверить все локальные ссылки изменённых документов и frontmatter
   девяти установленных `speckit-*` skills.
5. Сопоставить diff с исходным состоянием. Новый `spec.md`, `plan.md`
   или `tasks.md` в legacy-каталогах отсутствует; прежние документы не
   переобъявлены и не перенесены. Исходные пользовательские правки сохранены.

```bash
git diff --check
git status --short --untracked-files=all
make check
```

## Анализ и convergence

В агентской сессии проверить `spec.md`, `plan.md` и `tasks.md`
по `$speckit-analyze`: покрытие каждого FR, отсутствие конфликтов с
constitution и отсутствие задач вне пакета.

Затем `$speckit-converge` сопоставляет реализованную настройку и документы
с комплектом. Если обнаружен пробел, он добавляет задачу в `tasks.md`;
повторяются implement и converge до завершения. Converge не переписывает
спецификацию под фактический результат. Результаты текущего прогона
и ограничения находятся в [Review](tasks.md#review).
