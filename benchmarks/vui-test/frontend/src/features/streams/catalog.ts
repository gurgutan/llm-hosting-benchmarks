import { useCallback, useEffect, useState } from "react";

import type { LogExplorerApi, StreamCatalog } from "../../shared/api/client";

export type StreamCatalogState = ReturnType<typeof useStreamCatalog>;

export function useStreamCatalog(api: LogExplorerApi) {
  const [catalog, setCatalog] = useState<StreamCatalog | null>(null);
  const [loading, setLoading] = useState(Boolean(api.streams));
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(Boolean(api.streams));
    setError(null);
    setCatalog(null);
    if (!api.streams) return () => controller.abort();
    void api.streams(controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      if (!validCatalog(value)) throw new Error("Некорректный каталог стримов");
      setCatalog(value);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить каталог стримов");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, generation]);
  return { catalog, loading, error, reload };
}

function validCatalog(value: StreamCatalog) {
  return value && typeof value.source_id === "string" && value.source_id.length > 0
    && typeof value.revision === "string" && value.revision.length > 0
    && Array.isArray(value.streams) && value.streams.every((item) => item
      && typeof item.id === "string" && item.id.length > 0
      && typeof item.name === "string" && item.name.length > 0)
    && new Set(value.streams.map(({ id }) => id)).size === value.streams.length;
}
