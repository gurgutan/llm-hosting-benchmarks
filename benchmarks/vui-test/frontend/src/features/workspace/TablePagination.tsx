import type { TableResult } from "./messageTables";
import { TABLE_PAGE_SIZE } from "./pagination";

export function TablePagination({ result }: { result: TableResult }) {
  const total = result.count
    ? result.count.status === "ready" ? result.count.hits?.total : null
    : result.snapshot && "total_count" in result.snapshot ? result.snapshot.total_count : null;
  const last = total == null ? null : Math.max(1, Math.ceil(total / TABLE_PAGE_SIZE));
  const lastAvailable = last === null ? null : Math.min(last, result.maxPage);
  const capped = last === null
    ? result.page >= result.maxPage && Boolean(result.snapshot?.has_next)
    : last > result.maxPage;
  const start = Math.max(1, result.page - 2);
  const end = Math.min(lastAvailable ?? result.page, result.page + 2, result.maxPage);
  const pages = Array.from({ length: Math.max(0, end - start + 1) }, (_, index) => start + index);
  const loading = result.status === "loading";
  return <nav className="table-pagination" aria-label="Страницы таблицы">
    <span aria-hidden="true" />
    <div className="table-pagination-controls">
      <button type="button" disabled={loading || result.page === 1} onClick={() => result.setPage(1)} aria-label="Первая страница">&lt;&lt;</button>
      <button type="button" disabled={loading || result.page === 1} onClick={() => result.setPage(result.page - 1)} aria-label="Предыдущая страница">&lt;</button>
      {pages.map((page) => <button type="button" key={page} disabled={loading} aria-current={page === result.page ? "page" : undefined} onClick={() => result.setPage(page)}>{page}</button>)}
      <button type="button" disabled={loading || result.page >= result.maxPage || !result.snapshot?.has_next} onClick={() => result.setPage(result.page + 1)} aria-label="Следующая страница">&gt;</button>
      {lastAvailable !== null && <button type="button" disabled={loading || result.page >= lastAvailable} onClick={() => result.setPage(lastAvailable)} aria-label={capped ? "Последняя доступная страница" : "Последняя страница"}>&gt;&gt;</button>}
    </div>
    {last !== null && <span className="table-pagination-summary">{total} событий · {last} страниц</span>}
    {capped && <span className="table-pagination-limit" role="status">Доступно страниц: {result.maxPage}. Сузьте запрос или диапазон времени для просмотра остальных событий.</span>}
  </nav>;
}
