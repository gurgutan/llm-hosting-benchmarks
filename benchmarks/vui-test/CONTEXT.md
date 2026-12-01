# Log Explorer Context

Log Explorer supports interactive investigation of log events stored and
queried by VictoriaLogs. It owns investigation state and presentation, not log
storage or ingestion.

## Language

**VUI Permission (Право VUI)**:
Разрешение выполнить конкретное действие в VUI, включаемое в состав роли:
например, экспорт результатов или управление пользователями.
_Avoid_: Роль, LDAP-группа

**VUI Role (Роль VUI)**:
Именованный набор прав VUI: встроенный фиксированный или дополнительный,
настраиваемый в VUI. Пользователь и группа могут иметь несколько ролей;
роль существует отдельно от группы и способа входа.
_Avoid_: Группа пользователей, способ входа

**VUI Group (Группа VUI)**:
Объединение пользователей, которому назначаются роли VUI. Локальная группа
и её членство управляются в VUI, внешняя группа и её членство поступают из LDAP.
_Avoid_: Роль, набор прав

**LDAP Group (Группа LDAP)**:
Внешняя группа с составом из службы каталогов. Назначения ей ролей задаются
в VUI и сохраняются независимо от обновления LDAP-членства.
_Avoid_: Роль VUI, набор прав VUI

**VUI Role Assignment (Назначение роли VUI)**:
Связь пользователя или группы с ролью VUI. Назначение роли группе и членство
пользователя в группе — разные связи.
_Avoid_: Членство в группе, проверка пароля

**Operator (Оператор)**:
Встроенная роль VUI с фиксированными правами поиска, просмотра и экспорта
результатов в разрешённых источниках, создания личных Search Workspace и
работы с доступными ему workspace. Действия ограничиваются владением и
назначенным доступом; управление пользователями и источниками этой роли недоступно.
_Avoid_: Graylog Reader, администратор источника

**Administrator (Администратор)**:
Встроенная роль со всеми правами VUI, включая управление пользователями,
группами, дополнительными ролями, их правами и назначениями, источниками и
настройками; при подключении LDAP — его настройками и синхронизацией.
_Avoid_: Администратор внешней платформы, администратор LDAP-каталога

**Source Access (Доступ к источнику)**:
Назначенное в VUI пользователю или группе разрешение использовать конкретный
Source; дополняет функциональные права роли и не выдаётся через workspace.
_Avoid_: Роль, доступ к потоку событий

**Workspace Owner (Владелец workspace)**:
Пользователь VUI, которому принадлежит сохранённый workspace; новый workspace
личный. Владелец управляет предоставлением доступа и удалением объекта.
_Avoid_: Автор поискового запроса, владелец источника

**Workspace Access (Доступ к workspace)**:
Назначенный пользователю или группе просмотр либо редактирование сохранённой
конфигурации. Не включает права на её источник, результаты или управление доступом.
_Avoid_: Доступ к логам, копирование результатов поиска

**Stream**:
Нативная группа событий VictoriaLogs с общим набором stream fields.
Событие относится к одному стриму; выбор нескольких стримов включает события
из любого выбранного стрима. Не является объектом назначения прав VUI.
_Avoid_: Именованный произвольный фильтр, физическая копия логов

**Source**:
A configured query target representing one route to VictoriaLogs or vmauth.
_Avoid_: Instance, Data Source

**LogsQL Query**:
The search expression supplied by an operator and evaluated by VictoriaLogs.
_Avoid_: Filter string, compiled query

**Time Range**:
The interval within which a LogsQL Query is evaluated.
_Avoid_: Time filter

**Log Event**:
One field map returned by VictoriaLogs for a matching stored log record.
_Avoid_: Row, raw line

**Raw View**:
A JSON presentation of a Log Event's returned fields; it is not necessarily the
original ingested byte sequence.
_Avoid_: Original log

**Search Snapshot**:
The logs, hits, warnings, and timings produced by one query against one Source
and Time Range.
_Avoid_: Search result

**Query State**:
The restorable query, Time Range, Source selection, and display preferences for
an investigation; it never contains returned Log Events.
_Avoid_: Search configuration

**Field Profile**:
Workspace-local type and presentation metadata for one Source field, including
its label, unit, visibility, and allowed aggregate uses. It does not change
ingestion or the VictoriaLogs schema.
_Avoid_: Field schema, parsed field

**Widget**:
A configurable table, metric, histogram, or chart derived from the shared Query
State and Time Range plus an optional widget-local filter. It stores
configuration, never query results.
_Avoid_: Panel result, independent search

**Search Workspace**:
A versioned, restorable composition of Query State, Field Profiles, message
table configuration, Widgets, and their layout, using one active Source. It never contains returned Log
Events.
_Avoid_: Dashboard, Search Snapshot

**Context Snapshot**:
An ordered collection of Log Events around the timestamp of a selected event;
it does not contain hits or replace the active Search Snapshot.
_Avoid_: Neighbouring rows, context search result

**Saved View**:
Сохранённый именованный Search Workspace без результатов поиска. В целевой
модели имеет владельца и назначения просмотра/редактирования; предоставляется
целиком, без отдельной сущности сохранённого поиска.
_Avoid_: Saved Search, Dashboard

**Message Preview**:
An optional presentation of an event's message beneath its table cells,
separate from the selected columns and the expanded event fields.
_Avoid_: Message column, widget editor preview
