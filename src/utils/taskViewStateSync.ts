/** 任务卡片的折叠状态：只影响各客户端自己的界面，但随配置持久化。 */
export interface TaskViewState {
  expanded?: boolean;
  collapsedOptions?: Record<string, boolean>;
}

/**
 * 区分"本端沿用的折叠状态"与"写回共享配置的折叠状态"。
 *
 * importConfig 对折叠状态本地优先，避免别的客户端收起当前正在看的面板；
 * 但同步后的补写若直接写回本地值，两个视图不同的客户端（如桌面端与 WebUI）
 * 会在每次 config-changed 后互相覆盖，形成无限保存循环。
 * 因此写回时沿用最近导入快照中的值，只有本端在导入后改过的任务才写本地值。
 */
export class TaskViewStateSync {
  private persisted = new Map<string, TaskViewState>();
  private changed = new Set<string>();

  /** 导入快照时调用：记录快照中各任务持久化的折叠状态，并清空本端改动标记。 */
  adopt(tasks: Iterable<{ id: string } & TaskViewState>): void {
    this.persisted.clear();
    this.changed.clear();
    for (const task of tasks) {
      this.persisted.set(task.id, {
        expanded: task.expanded,
        collapsedOptions: task.collapsedOptions,
      });
    }
  }

  /** 本端用户改变了任务的折叠状态。 */
  markChanged(taskId: string): void {
    this.changed.add(taskId);
  }

  /** 生成配置时调用：返回该任务应写入共享配置的折叠状态。 */
  resolve(taskId: string, local: TaskViewState): TaskViewState {
    const persisted = this.persisted.get(taskId);
    if (!persisted || this.changed.has(taskId)) return local;
    return persisted;
  }
}
