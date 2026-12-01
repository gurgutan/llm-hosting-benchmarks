# Контракты API

- [OpenAPI backend](openapi.json)

`openapi.json` — самостоятельный документный артефакт и обновляется вместе с
решением об изменении публичного API. Backend не генерирует этот файл.
`make openapi` только синхронизирует TypeScript declarations frontend с
зафиксированной схемой.
