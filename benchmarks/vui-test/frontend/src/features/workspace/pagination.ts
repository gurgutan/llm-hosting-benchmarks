export const TABLE_PAGE_SIZE = 100;

/** Keep navigation on page one until the server advertises a finite offset cap. */
export function maximumPage(maximumOffset: number | undefined): number {
  return typeof maximumOffset === "number" && Number.isSafeInteger(maximumOffset) && maximumOffset >= 0
    ? Math.floor(maximumOffset / TABLE_PAGE_SIZE) + 1
    : 1;
}
