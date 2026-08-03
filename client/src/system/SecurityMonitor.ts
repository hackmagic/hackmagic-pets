/** 安全告警级别 */
export type AlertLevel = "info" | "warning" | "danger";

/** 安全事件 */
export interface SecurityAlert {
  id: string;
  level: AlertLevel;
  message: string;
  time: number;
  source: "process" | "cpu" | "network" | "file" | "system";
}

/**
 * 安全监控：
 * 浏览器环境模拟监控（CPU/内存/网络/异常进程）；
 * Tauri 环境可扩展调用系统 API 获取真实数据。
 */
export class SecurityMonitor {
  private alerts: SecurityAlert[] = [];
  private sampleCount = 0;
  private highCpuStreak = 0;

  onAlert: ((alert: SecurityAlert) => void) | null = null;

  /** 采集一次系统样本（模拟） */
  sample(): void {
    this.sampleCount++;
    // 模拟 CPU 占用
    const cpu = 20 + Math.random() * 60;
    const mem = 40 + Math.random() * 50;
    const net = Math.random() * 10;

    // 高 CPU 检测
    if (cpu > 80) {
      this.highCpuStreak++;
      if (this.highCpuStreak >= 3) {
        this.addAlert({
          level: "warning",
          message: `检测到高 CPU 占用 (${cpu.toFixed(0)}%)，疑似后台程序异常`,
          source: "cpu",
        });
        this.highCpuStreak = 0;
      }
    } else {
      this.highCpuStreak = 0;
    }

    // 内存占用过高
    if (mem > 85) {
      this.addAlert({
        level: "info",
        message: `内存占用偏高 (${mem.toFixed(0)}%)`,
        source: "system",
      });
    }

    // 异常网络
    if (net > 8) {
      this.addAlert({
        level: "warning",
        message: `检测到异常网络流量 (${net.toFixed(1)} MB/s)`,
        source: "network",
      });
    }
  }

  /** 外部注入真实告警（Tauri 系统钩子） */
  reportExternal(alert: Omit<SecurityAlert, "id" | "time">): void {
    this.addAlert(alert);
  }

  private addAlert(a: Omit<SecurityAlert, "id" | "time">): void {
    const alert: SecurityAlert = {
      ...a,
      id: `sec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: Date.now(),
    };
    // 去重：同 source+message 短时间不重复
    const dup = this.alerts.some(
      (x) =>
        x.source === alert.source &&
        x.message === alert.message &&
        Date.now() - x.time < 5000,
    );
    if (dup) return;
    this.alerts.unshift(alert);
    if (this.alerts.length > 50) this.alerts.length = 50;
    this.onAlert?.(alert);
  }

  get recent(): SecurityAlert[] {
    return this.alerts.slice(0, 10);
  }

  clear(): void {
    this.alerts = [];
  }
}
