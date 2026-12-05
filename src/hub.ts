import { EventEmitter } from 'node:events';
import net from 'node:net';

import { DISCOVER, HUB_CODE, isMotor, parseMessage } from './protocol.js';
import type { HubMessage, MotorType } from './protocol.js';

export interface HubLog {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface FoundShade {
  id: string;
  motor: MotorType;
  name: string;
}

interface HubEvents {
  ready: [shades: FoundShade[]];
  disconnected: [];
  message: [message: HubMessage];
  position: [id: string, closed: number];
  voltage: [id: string, volts: number];
}

interface Waiter {
  id: string;
  types: string[];
  finish(message: HubMessage | null): void;
}

const DEFAULT_TIMINGS = {
  connect: 5000,
  commandGap: 150,
  reply: 3000,
  position: 8000, // position replies cross the radio and take 2.5-4.7 s
  discoverQuiet: 2000,
  discoverMax: 8000,
  afterCommand: 2000, // hold position queries back so movement commands go first
  reconnectMin: 5000,
  reconnectMax: 120000,
};

export type HubTimings = typeof DEFAULT_TIMINGS;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const text = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class PulseHub extends EventEmitter<HubEvents> {
  public connected = false;
  public rxCount = 0;

  private readonly host: string;
  private readonly port: number;
  private readonly log: HubLog;
  private readonly t: HubTimings;
  private socket: net.Socket | null = null;
  private stopped = false;
  private readonly waiters = new Set<Waiter>();
  private sendChain: Promise<unknown> = Promise.resolve();
  private queryChain: Promise<unknown> = Promise.resolve();
  private readonly pendingQueries = new Map<string, Promise<number | null>>();
  private lastCommandAt = 0;
  private delay: number;
  private reconnectTimer?: NodeJS.Timeout;

  constructor(options: { host: string; port?: number; log: HubLog; timings?: Partial<HubTimings> }) {
    super();
    this.host = options.host;
    this.port = options.port ?? 1487;
    this.log = options.log;
    this.t = { ...DEFAULT_TIMINGS, ...options.timings };
    this.delay = this.t.reconnectMin;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    this.socket?.destroy();
  }

  // Drop the connection; the close handler reconnects.
  reset(): void {
    this.socket?.destroy();
  }

  private connect(): void {
    if (this.stopped) {
      return;
    }
    const socket = net.createConnection({ host: this.host, port: this.port });
    this.socket = socket;
    let buffer = '';
    socket.setEncoding('latin1');
    socket.setKeepAlive(true, 30000);
    const timer = setTimeout(() => socket.destroy(new Error('connection timed out')), this.t.connect);

    socket.on('connect', () => {
      clearTimeout(timer);
      this.onConnect(socket).catch((err: unknown) => {
        this.log.error(`Setup failed: ${text(err)}`);
        socket.destroy();
      });
    });
    socket.on('data', (chunk) => {
      buffer += String(chunk);
      const parts = buffer.split(';');
      buffer = parts.pop() ?? '';
      if (buffer.length > 4096) {
        buffer = '';
      }
      for (const part of parts) {
        try {
          this.onMessage(part);
        } catch (err) {
          this.log.error(`Could not handle a hub message: ${text(err)}`);
        }
      }
    });
    socket.on('error', (err) => this.log.warn(`Hub ${this.host}: ${err.message}`));
    socket.on('close', () => {
      clearTimeout(timer);
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      const was = this.connected;
      this.connected = false;
      for (const waiter of [...this.waiters]) {
        waiter.finish(null);
      }
      if (this.stopped) {
        return;
      }
      if (was) {
        this.emit('disconnected');
      }
      this.log.debug(`Reconnecting in ${Math.round(this.delay / 1000)} s`);
      this.reconnectTimer = setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, this.t.reconnectMax);
    });
  }

  private async onConnect(socket: net.Socket): Promise<void> {
    const shades = await this.discover();
    if (this.socket !== socket || socket.destroyed) {
      return;
    }
    if (shades.length === 0) {
      this.log.warn('Connected, but the hub listed no shades. Trying again.');
      socket.destroy();
      return;
    }
    this.connected = true;
    this.delay = this.t.reconnectMin;
    this.emit('ready', shades);
  }

  private async discover(): Promise<FoundShade[]> {
    const found = new Map<string, FoundShade>();
    let last = Date.now();
    const onVersion = (message: HubMessage) => {
      if (message.type !== 'version') {
        return;
      }
      if (!isMotor(message.code)) {
        if (message.code !== HUB_CODE) {
          this.log.info(`Leaving out ${message.id}: unknown device type "${message.code}"`);
        }
        return;
      }
      if (!found.has(message.id)) {
        last = Date.now();
      }
      found.set(message.id, { id: message.id, motor: message.code, name: '' });
    };
    this.on('message', onVersion);
    try {
      await this.send(DISCOVER);
      const end = Date.now() + this.t.discoverMax;
      while (Date.now() < end && Date.now() - last < this.t.discoverQuiet) {
        await sleep(50);
      }
    } finally {
      this.off('message', onVersion);
    }
    for (const shade of found.values()) {
      const reply = await this.request(shade.id, 'NAME?', ['name'], this.t.reply);
      if (reply?.type === 'name') {
        shade.name = reply.name;
      }
    }
    return [...found.values()];
  }

  private onMessage(raw: string): void {
    const message = parseMessage(raw);
    if (!message) {
      return;
    }
    this.rxCount += 1;
    this.log.debug(`<- ${raw.trim()}`);
    this.emit('message', message);
    for (const waiter of [...this.waiters]) {
      if (waiter.id === message.id && waiter.types.includes(message.type)) {
        waiter.finish(message);
      }
    }
    if (message.type === 'position') {
      this.emit('position', message.id, message.closed);
    } else if (message.type === 'voltage') {
      this.emit('voltage', message.id, message.volts);
    }
  }

  // Commands go out one at a time with a short gap so the hub isn't flooded.
  private send(command: string): Promise<void> {
    const run = this.sendChain.then(async () => {
      const socket = this.socket;
      if (!socket || socket.destroyed) {
        throw new Error('not connected to the hub');
      }
      this.log.debug(`-> ${command}`);
      socket.write(`${command}\n`);
      await sleep(this.t.commandGap);
    });
    this.sendChain = run.catch(() => undefined);
    return run;
  }

  private async request(id: string, action: string, types: string[], timeout: number): Promise<HubMessage | null> {
    let resolveReply: (message: HubMessage | null) => void = () => undefined;
    const reply = new Promise<HubMessage | null>((resolve) => {
      resolveReply = resolve;
    });
    const waiter: Waiter = {
      id,
      types,
      finish: (message) => {
        this.waiters.delete(waiter);
        resolveReply(message);
      },
    };
    this.waiters.add(waiter);
    let timer: NodeJS.Timeout | undefined;
    try {
      await this.send(`!${id}${action};`);
      timer = setTimeout(() => waiter.finish(null), timeout);
      return await reply;
    } finally {
      clearTimeout(timer);
      this.waiters.delete(waiter);
    }
  }

  async command(id: string, action: string): Promise<void> {
    this.lastCommandAt = Date.now();
    await this.send(`!${id}${action};`);
    this.lastCommandAt = Date.now();
  }

  // Percent closed, or null if the shade didn't answer. Queries run one at a
  // time, and a shade already waiting to be asked isn't asked twice.
  queryPosition(id: string): Promise<number | null> {
    const pending = this.pendingQueries.get(id);
    if (pending) {
      return pending;
    }
    const run = this.queryChain.then(async () => {
      try {
        let wait: number;
        while ((wait = this.lastCommandAt + this.t.afterCommand - Date.now()) > 0) {
          await sleep(wait);
        }
        if (!this.socket) {
          return null;
        }
        const reply = await this.request(id, 'r?', ['position', 'error'], this.t.position);
        return reply?.type === 'position' ? reply.closed : null;
      } catch {
        return null;
      } finally {
        this.pendingQueries.delete(id);
      }
    });
    this.pendingQueries.set(id, run);
    this.queryChain = run;
    return run;
  }

  // The hub answers from memory, so this doesn't use the radio.
  async queryVoltage(id: string): Promise<number | null> {
    try {
      const reply = await this.request(id, 'pVc?', ['voltage', 'error'], this.t.reply);
      return reply?.type === 'voltage' ? reply.volts : null;
    } catch {
      return null;
    }
  }
}
