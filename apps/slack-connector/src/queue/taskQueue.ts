export interface WorkerTask {
  channel: string;
  threadTs: string;
  text: string;
  /** Resolved by the receiver (program logic, not the model) before enqueueing. */
  agentName: string;
  /** True when the thread started with no `@bot agent-name` directive, so `agentName` fell back to default. */
  fallbackNotice: boolean;
}

export interface TaskQueue {
  enqueue(task: WorkerTask): Promise<void>;
}
