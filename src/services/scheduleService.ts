import { useAppStore } from '@/stores/appStore';
import { loggers } from '@/utils';
import { isAdminRestartError } from '@/utils/taskErrors';
import type { Instance } from '@/types/interface';

const log = loggers.task;

const STORAGE_KEY_TRIGGERED = 'mxu_schedule_triggeredSlots';

const CHECK_INTERVAL_MS = 30_000; // 每 30 秒轮询一次（分钟精度下降低到点延迟）
const SLOT_TTL_MS = 48 * 60 * 60 * 1000; // 触发记录保留 48 小时
const DEBOUNCE_MS = 2_000; // 事件触发后 2 秒内去重

export type ScheduleTriggerCallback = (
  instance: Instance,
  policyName: string,
  slotLabel: string,
) => Promise<boolean>;

function formatSlotKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d}-${h}-${mi}`;
}

function minuteStart(date: Date): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
  );
}

function buildTriggeredSlotKey(instanceId: string, slotStr: string): string {
  return `${instanceId}:${slotStr}`;
}

function normalizeTriggeredSlotKey(key: string): string | null {
  const lastColon = key.lastIndexOf(':');
  if (lastColon <= 0) {
    return null;
  }

  const slotStr = key.substring(lastColon + 1);
  if (!/^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}$/.test(slotStr)) {
    return null;
  }

  const prefix = key.substring(0, lastColon);
  const firstColon = prefix.indexOf(':');
  const instanceId = firstColon === -1 ? prefix : prefix.substring(0, firstColon);

  return instanceId ? buildTriggeredSlotKey(instanceId, slotStr) : null;
}

class ScheduleService {
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private nativeClock: AbortController | null = null;
  private checking = false;
  private checkPending = false;
  // 权限提示只在当前进程内去重，让提权重启后的调度器仍能检查本分钟。
  private readonly permissionSlots = new Map<string, string>();
  private triggerFn: ScheduleTriggerCallback | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  private getTriggeredSlots(): Set<string> {
    try {
      const val = localStorage.getItem(STORAGE_KEY_TRIGGERED);
      if (!val) {
        return new Set();
      }

      const rawSlots: unknown = JSON.parse(val);
      if (!Array.isArray(rawSlots)) {
        return new Set();
      }

      const normalized = new Set<string>();
      let changed = false;

      for (const item of rawSlots) {
        if (typeof item !== 'string') {
          changed = true;
          continue;
        }

        const normalizedKey = normalizeTriggeredSlotKey(item);
        if (!normalizedKey) {
          changed = true;
          continue;
        }

        normalized.add(normalizedKey);
        if (normalizedKey !== item) {
          changed = true;
        }
      }

      if (changed) {
        this.setTriggeredSlots(normalized);
      }

      return normalized;
    } catch {
      return new Set();
    }
  }

  private setTriggeredSlots(slots: Set<string>) {
    localStorage.setItem(STORAGE_KEY_TRIGGERED, JSON.stringify([...slots]));
  }

  private cleanupOldSlots() {
    const slots = this.getTriggeredSlots();
    if (slots.size === 0) return;

    const cutoff = Date.now() - SLOT_TTL_MS;
    const cleaned = new Set<string>();

    for (const key of slots) {
      // 当前格式: instanceId:YYYY-MM-DD-HH-mm
      const lastColon = key.lastIndexOf(':');
      const slotStr = key.substring(lastColon + 1);
      const [y, mo, d, h, mi] = slotStr.split('-').map(Number);
      const slotTs = new Date(y, mo - 1, d, h, mi).getTime();
      if (slotTs >= cutoff) {
        cleaned.add(key);
      }
    }

    if (cleaned.size !== slots.size) {
      this.setTriggeredSlots(cleaned);
    }
  }

  setTriggerCallback(fn: ScheduleTriggerCallback | null) {
    this.triggerFn = fn;
  }

  /** 用户明确取消的实例不能随其他实例的提权重启再次执行。 */
  cancelPendingSlot(instanceId: string) {
    const slot = this.permissionSlots.get(instanceId);
    if (!slot) return;
    this.setTriggeredSlots(this.getTriggeredSlots().add(slot));
    this.permissionSlots.delete(instanceId);
  }

  start(waitForMinute?: () => Promise<void>) {
    if (this.intervalId || this.nativeClock) return;

    if (waitForMinute) {
      log.info('[调度器] 使用 macOS 原生分钟计时器');
      this.nativeClock = new AbortController();
      void this.runNativeClock(waitForMinute, this.nativeClock.signal);
    } else {
      this.startPolling();
    }
    void this.check();

    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    window.addEventListener('focus', this.handleFocus);
  }

  private startPolling() {
    log.info('[调度器] 启动，轮询间隔', CHECK_INTERVAL_MS / 1000, '秒');
    this.intervalId = setInterval(() => this.check(), CHECK_INTERVAL_MS);
  }

  // 原生等待最多一个自然分钟。稍晚于目标边界仍未收到 IPC 回应时切回轮询。
  private async waitWithTimeout(wait: () => Promise<void>, signal: AbortSignal) {
    let timer: ReturnType<typeof setTimeout>;
    let cancel: () => void;
    const deadline = new Promise<void>((resolve, reject) => {
      cancel = resolve;
      timer = setTimeout(
        () => reject(new Error('minute timer IPC timeout')),
        60_000 - (Date.now() % 60_000) + 5_000,
      );
      signal.addEventListener('abort', cancel, { once: true });
    });
    try {
      await Promise.race([wait(), deadline]);
    } finally {
      clearTimeout(timer!);
      signal.removeEventListener('abort', cancel!);
    }
  }

  private async runNativeClock(waitForMinute: () => Promise<void>, signal: AbortSignal) {
    while (!signal.aborted) {
      try {
        await this.waitWithTimeout(waitForMinute, signal);
      } catch (error) {
        if (signal.aborted) return;
        log.warn('[调度器] 原生计时不可用，恢复前端轮询', error);
        this.nativeClock = null;
        this.startPolling();
        void this.check();
        return;
      }
      // 原生等待可能在策略关闭或重新注册后才返回。
      if (!signal.aborted) void this.check();
    }
  }

  stop() {
    this.checkPending = false;
    this.nativeClock?.abort();
    this.nativeClock = null;
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('focus', this.handleFocus);

    log.info('[调度器] 已停止');
  }

  private handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      log.info('[调度器] 窗口可见，触发检查');
      this.debouncedCheck();
    }
  };

  private handleFocus = () => {
    log.info('[调度器] 窗口获得焦点，触发检查');
    this.debouncedCheck();
  };

  private debouncedCheck() {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.check();
    }, DEBOUNCE_MS);
  }

  async check() {
    if (!this.triggerFn || useAppStore.getState().restartingAsAdmin) return;
    if (this.checking) {
      // 启动前置操作可能跨分钟，结束后只重新检查当下，不追补过去的时间槽。
      this.checkPending = true;
      return;
    }
    this.checking = true;

    try {
      const now = new Date();
      const currentSlot = minuteStart(now);
      const weekday = currentSlot.getDay();
      const timeStr = `${String(currentSlot.getHours()).padStart(2, '0')}:${String(
        currentSlot.getMinutes(),
      ).padStart(2, '0')}`;
      const slotStr = formatSlotKey(currentSlot);

      this.cleanupOldSlots();
      const triggeredSlots = this.getTriggeredSlots();
      let slotsModified = false;

      const { instances } = useAppStore.getState();

      for (const original of instances) {
        const state = useAppStore.getState();
        if (state.restartingAsAdmin) break;
        // 上一个实例可能在等待前置操作时跨过分钟边界。
        if (formatSlotKey(new Date()) !== slotStr) {
          this.checkPending = true;
          break;
        }
        const inst =
          state.instances === instances
            ? original
            : state.instances.find((i) => i.id === original.id);
        if (!inst) continue;
        const policies = inst.schedulePolicies || [];

        for (const policy of policies) {
          if (!policy?.enabled) continue;
          if (!Array.isArray(policy.weekdays) || !policy.weekdays.includes(weekday)) continue;
          if (!Array.isArray(policy.times) || !policy.times.includes(timeStr)) continue;

          const slotKey = buildTriggeredSlotKey(inst.id, slotStr);
          if (triggeredSlots.has(slotKey) || this.permissionSlots.get(inst.id) === slotKey) break;

          if (inst.isRunning || state.instanceStarting[inst.id]) {
            log.info(
              `[调度器] 实例 "${inst.name}" 正在运行，跳过时间槽 ${slotStr} 策略 "${policy.name}"`,
            );
            triggeredSlots.add(slotKey);
            slotsModified = true;
            break;
          }

          log.info(
            `[调度器] 准时触发: 时间槽 ${slotStr}, 实例 "${inst.name}", 策略 "${policy.name}"`,
          );

          try {
            const started = await this.triggerFn(inst, policy.name, timeStr);
            if (
              !started &&
              useAppStore.getState().permissionRequests.some((item) => item.id === inst.id)
            ) {
              this.permissionSlots.set(inst.id, slotKey);
              break;
            }
          } catch (err) {
            // WebUI 发起的提权不会设置桌面端标记。让本分钟的下次检查重新判断。
            if (isAdminRestartError(err)) break;
            log.error(`[调度器] 触发失败:`, err);
          }

          triggeredSlots.add(slotKey);
          slotsModified = true;
          // 每个实例每个时间槽只执行第一个匹配策略
          break;
        }
      }

      if (slotsModified) {
        // 等待其他实例启动时，用户也可能已经取消了权限提示。
        this.setTriggeredSlots(new Set([...triggeredSlots, ...this.getTriggeredSlots()]));
      }
    } finally {
      this.checking = false;
      if (this.checkPending) {
        this.checkPending = false;
        if (this.nativeClock || this.intervalId) void this.check();
      }
    }
  }
}

export const scheduleService = new ScheduleService();
