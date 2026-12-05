import type { HubLog, PulseHub } from './hub.js';
import { batteryPercent, moveAction } from './protocol.js';

const LOW_BATTERY = 20;
const TOLERANCE = 2;
const FOLLOW_UPS = [4000, 12000, 25000, 45000];
// A shade that reports the same position this far apart has stopped. Replies
// often arrive twice within milliseconds, so a repeat alone proves nothing.
const STILL_TIME = 6000;

export interface ShadeOptions {
  id: string;
  name: string;
  hub: Pick<PulseHub, 'command' | 'queryPosition'>;
  log: HubLog;
  reverse?: boolean;
  position?: number;
  onChange?: () => void;
  followUps?: number[];
  debounce?: number;
  stillTime?: number;
}

// One shade's state. Positions here are HomeKit's: percent open.
export class Shade {
  public readonly id: string;
  public readonly name: string;
  public position: number;
  public target: number;
  public moving = false;
  public battery: number | null = null;
  public answers = false; // has reported its position at least once
  public lastQueryAt = 0;

  private readonly hub: ShadeOptions['hub'];
  private readonly log: HubLog;
  private readonly reverse: boolean;
  private readonly onChange: () => void;
  private readonly followUps: number[];
  private readonly debounce: number;
  private readonly stillTime: number;
  private reported = false; // has reported since the last command
  private moveId = 0;
  private startPosition: number;
  private still: { position: number; since: number } | null = null;
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(options: ShadeOptions) {
    this.id = options.id;
    this.name = options.name;
    this.hub = options.hub;
    this.log = options.log;
    this.reverse = options.reverse ?? false;
    this.onChange = options.onChange ?? (() => undefined);
    this.followUps = options.followUps ?? FOLLOW_UPS;
    this.debounce = options.debounce ?? 300;
    this.stillTime = options.stillTime ?? STILL_TIME;
    this.position = options.position ?? 0;
    this.target = this.position;
    this.startPosition = this.position;
  }

  get direction(): -1 | 0 | 1 {
    if (!this.moving || this.target === this.position) {
      return 0;
    }
    return this.target > this.position ? 1 : -1;
  }

  get lowBattery(): boolean {
    return this.battery !== null && this.battery <= LOW_BATTERY;
  }

  dispose(): void {
    this.moveId += 1;
    this.cancelTimers();
  }

  // Home can send several targets in a row while a slider moves; only the last is sent.
  setTarget(percent: number): void {
    const moveId = ++this.moveId;
    this.cancelTimers();
    this.target = percent;
    this.startPosition = this.position;
    this.still = null;
    this.moving = true;
    this.reported = false;
    this.onChange();
    this.later(this.debounce, async () => {
      this.log.info(`${this.name}: moving to ${percent}% open`);
      try {
        await this.hub.command(this.id, moveAction(percent, this.reverse));
      } catch (err) {
        this.log.warn(`${this.name}: command not sent (${err instanceof Error ? err.message : String(err)})`);
        if (moveId === this.moveId) {
          this.settle(this.position);
        }
        return;
      }
      if (moveId !== this.moveId) {
        return;
      }
      this.followUps.forEach((ms, i) => this.later(ms, () => this.followUp(moveId, i === this.followUps.length - 1)));
    });
  }

  async hold(): Promise<void> {
    const moveId = ++this.moveId;
    this.cancelTimers();
    await this.hub.command(this.id, 's');
    if (moveId !== this.moveId) {
      return;
    }
    const closed = await this.hub.queryPosition(this.id);
    if (moveId === this.moveId) {
      this.settle(closed === null ? this.position : this.toOpen(closed));
    }
  }

  onPosition(closed: number): void {
    const open = this.toOpen(closed);
    this.answers = true;
    this.reported = true;
    if (!this.moving) {
      // Moved by a remote, a timer or the Automate app.
      this.position = open;
      this.target = open;
      this.onChange();
    } else if (Math.abs(open - this.target) <= TOLERANCE) {
      this.settle(this.target);
    } else if (this.stoppedShort(open)) {
      this.log.info(`${this.name}: stopped at ${open}% open (asked for ${this.target}%)`);
      this.settle(open);
    } else {
      this.position = open;
      this.onChange();
    }
  }

  onVoltage(volts: number): void {
    this.battery = batteryPercent(volts);
    this.onChange();
  }

  // Motors can be slow to start, so sitting at the start position doesn't count.
  private stoppedShort(open: number): boolean {
    if (this.still?.position !== open) {
      this.still = { position: open, since: Date.now() };
    }
    return open !== this.startPosition && Date.now() - this.still.since >= this.stillTime;
  }

  private async followUp(moveId: number, last: boolean): Promise<void> {
    if (moveId !== this.moveId || !this.moving) {
      return;
    }
    const closed = await this.hub.queryPosition(this.id);
    if (!last || moveId !== this.moveId || !this.moving) {
      return;
    }
    if (closed !== null) {
      this.settle(this.toOpen(closed));
    } else if (this.reported) {
      this.settle(this.position);
    } else {
      this.log.warn(`${this.name}: no position report after moving, assuming ${this.target}% open`);
      this.settle(this.target);
    }
  }

  private toOpen(closed: number): number {
    return this.reverse ? closed : 100 - closed;
  }

  private settle(position: number): void {
    this.cancelTimers();
    this.moving = false;
    this.position = position;
    this.target = position;
    this.onChange();
  }

  private later(ms: number, fn: () => Promise<void>): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn().catch((err: unknown) => this.log.error(`${this.name}: ${err instanceof Error ? err.message : String(err)}`));
    }, ms);
    this.timers.add(timer);
  }

  private cancelTimers(): void {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }
}
