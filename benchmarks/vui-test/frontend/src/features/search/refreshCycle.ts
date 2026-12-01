import { ApiRequestError, type SearchSnapshot } from "../../shared/api/client";

export type RefreshOutcome = "success" | "retryable" | "permanent";

/** Owns the cancellable operations and registration barrier of one search. */
export class SearchCycle {
  private readonly controller = new AbortController();
  private readonly automaticController = new AbortController();
  private readonly tasks = new Set<symbol>();
  private readonly listeners = new Set<() => void>();
  private sealed = false;
  private completed = false;
  private version = 0;
  private failure: RefreshOutcome = "success";

  constructor(readonly automatic: boolean) {}

  get signal(): AbortSignal { return this.controller.signal; }
  get revision(): number { return this.version; }
  get outcome(): RefreshOutcome { return this.failure; }
  get settled(): boolean { return this.sealed && !this.tasks.size && !this.signal.aborted; }
  get automaticCanceled(): boolean { return this.automaticController.signal.aborted; }
  get automaticPending(): boolean { return this.automatic && !this.completed && !this.automaticCanceled && !this.signal.aborted; }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** Reopens registration before starting a root or derived operation. */
  begin(controller?: AbortController, automatic = this.automaticPending): () => void {
    if (this.signal.aborted) { controller?.abort(); return () => {}; }
    const task = Symbol();
    const abort = () => controller?.abort();
    const finish = () => {
      this.signal.removeEventListener("abort", abort);
      this.automaticController.signal.removeEventListener("abort", cancelAutomatic);
      if (this.tasks.delete(task)) {
        if (this.settled) this.completed = true;
        this.notify();
      }
    };
    const cancelAutomatic = () => { controller?.abort(); finish(); };
    this.signal.addEventListener("abort", abort, { once: true });
    if (automatic) this.automaticController.signal.addEventListener("abort", cancelAutomatic, { once: true });
    this.sealed = false;
    this.tasks.add(task);
    this.notify();
    return finish;
  }

  /** Closes registration after all workspace effects have registered work. */
  seal(): void {
    if (this.sealed) return;
    this.sealed = true;
    if (this.settled) this.completed = true;
    this.notify();
  }

  abort(): void {
    if (this.signal.aborted) return;
    this.controller.abort();
    this.notify();
  }

  /** Cancels refresh work while preserving explicit user operations. */
  cancelAutomatic(): void {
    if (!this.automaticPending) return;
    this.automaticController.abort();
    this.seal();
    this.notify();
  }

  reportFailure(reason: unknown): void {
    if (this.signal.aborted) return;
    const outcome = reason instanceof ApiRequestError && (reason.status === 429
      || reason.retryable === true) ? "retryable" : "permanent";
    if (this.failure === "permanent" || this.failure === outcome) return;
    this.failure = outcome;
    this.notify();
  }

  reportSnapshot(snapshot: Pick<SearchSnapshot, "warnings">): void {
    snapshot.warnings.forEach((warning) => this.reportFailure(new ApiRequestError(warning.message, warning)));
  }

  private notify(): void {
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }
}
