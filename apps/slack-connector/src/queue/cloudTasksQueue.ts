import { CloudTasksClient } from "@google-cloud/tasks";
import type { TaskQueue, WorkerTask } from "./taskQueue.js";

export interface CloudTasksQueueOptions {
  projectId: string;
  location: string;
  queue: string;
  /** This service's own `/internal/tasks/process` URL, invoked by Cloud Tasks. */
  targetUrl: string;
  /** Shared secret checked by the internal route to reject unsolicited callers. */
  internalTaskSecret: string;
}

/**
 * Production task queue: the receiver enqueues a Cloud Task pointing back at this
 * service's own worker route, so the request/response cycle for the Slack ack stays
 * fast while the actual agent run happens in a separate, normally-billed invocation.
 * Not covered by unit tests here — requires live GCP credentials.
 */
export class CloudTasksQueue implements TaskQueue {
  private readonly client = new CloudTasksClient();

  constructor(private readonly options: CloudTasksQueueOptions) {}

  async enqueue(task: WorkerTask): Promise<void> {
    const parent = this.client.queuePath(
      this.options.projectId,
      this.options.location,
      this.options.queue,
    );
    await this.client.createTask({
      parent,
      task: {
        httpRequest: {
          httpMethod: "POST",
          url: this.options.targetUrl,
          headers: {
            "Content-Type": "application/json",
            "X-Internal-Task-Secret": this.options.internalTaskSecret,
          },
          body: Buffer.from(JSON.stringify(task)).toString("base64"),
        },
      },
    });
  }
}
