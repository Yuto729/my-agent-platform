export interface WorkerTask {
  channel: string;
  threadTs: string;
  text: string;
}

export interface TaskQueue {
  enqueue(task: WorkerTask): Promise<void>;
}
