# ADR-0040: точное relative-окно времени с обратной совместимостью

Дата: 19.09.2026. Статус: принято в рамках REQ-45.

## Контекст

Компактный selector передавал только `duration`, поэтому мог описать окно,
заканчивающееся сейчас, но не исторический интервал вида «от 5 минут назад до
2 минут назад». Новое окно выбора времени должно повторить существенную часть
поведения Graylog: relative с двумя границами, absolute через календарь и
точность до секунд.

## Решение

Публичный relative-контракт расширяется формой
`{type: "relative", from: "5m", until: "2m"|"now"}`. Старый
`{type: "relative", duration: "15m"}` остаётся валидным. В domain-контракте
`RelativeTimeRange` хранит ширину окна в `duration` и смещение конца от момента
запроса в `until`; default `until=0` сохраняет поведение старых вызовов.

Для workspace precise relative сохраняется в nullable полях
`relativeFrom`/`relativeUntil`, а старые `preset` и absolute `startIso`/`endIso`
не меняются. URL-state использует `range=relative&from=...&until=...`.

Окно выбора реализуется локальным modal-компонентом с вкладками Relative и
Absolute. Черновик изменяется до подтверждения; Cancel и Escape его не
применяют. Absolute даты и время преобразуются в IANA-зоне workspace через
существующий timezone parser.

## Причины

- Две границы нужны для точного исторического relative-интервала.
- Сохранение legacy `duration` не ломает старые ссылки, workspace и внутренние
  вызовы.
- Раздельные поля workspace позволяют читать старые документы без миграции.
- Единый resolved absolute range сохраняет серверные лимиты и согласованность
  query/hits/context/fields/aggregate.

## Последствия и проверка

OpenAPI и TypeScript-контракт получают optional legacy/new relative-поля;
валидаторы запрещают неполные пары и `from <= until`. Проверяются domain
resolution, HTTP validation, URL/workspace round-trip, отмена modal,
клавиатурный выход и Chromium-flow календаря.
