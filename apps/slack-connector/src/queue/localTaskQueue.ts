import type { Logger } from "@my-agent-platform/logger";
import type { TaskQueue, WorkerTask } from "./taskQueue.js";

/**
 * Dev/local fallback: runs the task handler in-process, detached from the
 * receiver's request/response cycle, instead of a real Cloud Tasks round trip.
 */
export class LocalTaskQueue implements TaskQueue {
  constructor(
    private readonly handler: (task: WorkerTask) => Promise<void>,
    private readonly logger: Logger,
  ) {}

  async enqueue(task: WorkerTask): Promise<void> {
    queueMicrotask(() => {
      this.handler(task).catch((error) => {
        this.logger.error(
          { error: error instanceof Error ? error.message : String(error), task },
          "local task handler failed",
        );
      });
    });
  }
}
