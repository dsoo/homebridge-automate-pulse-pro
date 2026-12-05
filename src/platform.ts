import type {
  API,
  CharacteristicValue,
  DynamicPlatformPlugin,
  Logging,
  PlatformAccessory,
  PlatformConfig,
} from 'homebridge';

import { PulseHub } from './hub.js';
import type { FoundShade } from './hub.js';
import { homekitName } from './protocol.js';
import type { MotorType } from './protocol.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { Shade } from './shade.js';

const BATTERY_INTERVAL = 600_000;
const RETRY_INTERVAL = 3_600_000; // shades that have never answered
const OFFLINE_GRACE = 60_000;
const SILENT_POLLS = 2;

interface ShadeContext {
  id: string;
  motor: MotorType;
  name: string;
  position?: number;
}

type ShadeAccessory = PlatformAccessory<ShadeContext>;

export class AutomatePulseProPlatform implements DynamicPlatformPlugin {
  private readonly accessories = new Map<string, ShadeAccessory>();
  private readonly shades = new Map<string, Shade>();
  private readonly exclude: Set<string>;
  private disconnectedAt = Date.now();
  private lastBattery = 0;
  private silentPolls = 0;
  private polling = false;
  private pollTimer?: NodeJS.Timeout;

  constructor(
    private readonly log: Logging,
    private readonly config: PlatformConfig,
    private readonly api: API,
  ) {
    const exclude: unknown[] = Array.isArray(config.exclude) ? config.exclude : [];
    this.exclude = new Set(exclude.map((id) => String(id).toUpperCase()));

    if (!config.host) {
      this.log.error('Add the hub IP address to the plugin settings.');
      return;
    }
    const pollInterval = Math.max(60, Number(config.pollInterval) || 300) * 1000;
    const hub = new PulseHub({ host: String(config.host), port: Number(config.port) || 1487, log });
    hub.on('ready', (shades) => this.onReady(hub, shades));
    hub.on('disconnected', () => {
      this.disconnectedAt = Date.now();
      this.log.warn('Lost the connection to the hub, reconnecting.');
    });
    hub.on('position', (id, closed) => this.shades.get(id)?.onPosition(closed));
    hub.on('voltage', (id, volts) => this.shades.get(id)?.onVoltage(volts));

    api.on('didFinishLaunching', () => {
      for (const accessory of [...this.accessories.values()]) {
        if (this.exclude.has(accessory.context.id)) {
          this.remove(accessory);
        } else {
          this.setUp(hub, accessory);
        }
      }
      hub.start();
      this.pollTimer = setInterval(() => void this.poll(hub), pollInterval);
    });
    api.on('shutdown', () => {
      clearInterval(this.pollTimer);
      for (const shade of this.shades.values()) {
        shade.dispose();
      }
      hub.stop();
    });
  }

  configureAccessory(accessory: PlatformAccessory): void {
    const cached = accessory as ShadeAccessory;
    this.accessories.set(cached.context.id, cached);
  }

  private remove(accessory: ShadeAccessory): void {
    this.log.info(`Removing ${accessory.displayName}`);
    this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    this.accessories.delete(accessory.context.id);
  }

  // Shades missing from a discovery are kept: they may be asleep or out of range.
  private onReady(hub: PulseHub, found: FoundShade[]): void {
    this.log.info(`Connected to the hub, ${found.length} shades found.`);
    for (const { id, motor, name } of found) {
      if (this.exclude.has(id) || this.shades.has(id)) {
        continue;
      }
      const label = homekitName(name, id);
      const accessory: ShadeAccessory = new this.api.platformAccessory<ShadeContext>(
        label,
        this.api.hap.uuid.generate(`automate-pulse-pro.${id}`),
        this.api.hap.Categories.WINDOW_COVERING,
      );
      accessory.context = { id, motor, name: label };
      this.log.info(`Adding ${label} (${id})`);
      this.accessories.set(id, accessory);
      this.setUp(hub, accessory);
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    }
    this.lastBattery = 0;
    for (const shade of this.shades.values()) {
      shade.lastQueryAt = 0;
    }
    void this.poll(hub);
  }

  private setUp(hub: PulseHub, accessory: ShadeAccessory): void {
    const { Service, Characteristic: C, HapStatusError, HAPStatus } = this.api.hap;
    const { id, motor, name } = accessory.context;

    accessory.getService(Service.AccessoryInformation)
      ?.setCharacteristic(C.Manufacturer, 'Rollease Acmeda')
      .setCharacteristic(C.Model, 'Automate shade')
      .setCharacteristic(C.SerialNumber, `Automate-${id}`);

    const covering = accessory.getService(Service.WindowCovering) ?? accessory.addService(Service.WindowCovering, name);
    const battery = motor === 'D'
      ? accessory.getService(Service.Battery) ?? accessory.addService(Service.Battery, `${name} Battery`)
      : null;

    const stateOf = (shade: Shade) => {
      if (shade.direction > 0) {
        return C.PositionState.INCREASING;
      }
      return shade.direction < 0 ? C.PositionState.DECREASING : C.PositionState.STOPPED;
    };
    const shade: Shade = new Shade({
      id,
      name,
      hub,
      log: this.log,
      reverse: this.config.reversePosition === true,
      position: accessory.context.position,
      onChange: () => {
        accessory.context.position = shade.position;
        covering.updateCharacteristic(C.TargetPosition, shade.target);
        covering.updateCharacteristic(C.CurrentPosition, shade.position);
        covering.updateCharacteristic(C.PositionState, stateOf(shade));
        if (battery && shade.battery !== null) {
          battery.updateCharacteristic(C.BatteryLevel, shade.battery);
          battery.updateCharacteristic(C.StatusLowBattery, shade.lowBattery ? 1 : 0);
        }
      },
    });
    this.shades.set(id, shade);

    const unavailable = () => new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    const read = (fn: () => CharacteristicValue) => () => {
      if (!hub.connected && Date.now() - this.disconnectedAt > OFFLINE_GRACE) {
        throw unavailable();
      }
      return fn();
    };
    covering.getCharacteristic(C.CurrentPosition).onGet(read(() => shade.position));
    covering.getCharacteristic(C.PositionState).onGet(read(() => stateOf(shade)));
    covering.getCharacteristic(C.TargetPosition)
      .onGet(read(() => shade.target))
      .onSet((value) => {
        if (!hub.connected) {
          throw unavailable();
        }
        shade.setTarget(Number(value));
      });
    covering.getCharacteristic(C.HoldPosition).onSet(async (value) => {
      if (!value) {
        return;
      }
      try {
        await shade.hold();
      } catch (err) {
        this.log.warn(`${name}: stop not sent (${err instanceof Error ? err.message : String(err)})`);
        throw unavailable();
      }
    });
    if (battery) {
      battery.getCharacteristic(C.BatteryLevel).onGet(() => shade.battery ?? 100);
      battery.getCharacteristic(C.StatusLowBattery).onGet(() => (shade.lowBattery ? 1 : 0));
      battery.updateCharacteristic(C.ChargingState, C.ChargingState.NOT_CHARGEABLE);
    }
  }

  private async poll(hub: PulseHub): Promise<void> {
    if (this.polling || !hub.connected) {
      return;
    }
    this.polling = true;
    try {
      const before = hub.rxCount;
      const now = Date.now();
      if (now - this.lastBattery >= BATTERY_INTERVAL) {
        this.lastBattery = now;
        for (const shade of this.shades.values()) {
          await hub.queryVoltage(shade.id);
        }
      }
      for (const shade of this.shades.values()) {
        if (!hub.connected) {
          return;
        }
        if (shade.moving || (!shade.answers && now - shade.lastQueryAt < RETRY_INTERVAL)) {
          continue;
        }
        shade.lastQueryAt = now;
        if ((await hub.queryPosition(shade.id)) === null) {
          this.log.debug(`${shade.name}: no answer to a position query`);
        }
      }
      // An open connection that has gone quiet: ask for something the hub
      // answers from memory, and reconnect if that fails twice.
      if (!hub.connected || hub.rxCount !== before) {
        this.silentPolls = 0;
        return;
      }
      const first = this.shades.values().next().value;
      const alive = first !== undefined && (await hub.queryVoltage(first.id)) !== null;
      this.silentPolls = alive ? 0 : this.silentPolls + 1;
      if (this.silentPolls >= SILENT_POLLS) {
        this.silentPolls = 0;
        this.log.warn('The hub stopped answering, reconnecting.');
        hub.reset();
      }
    } catch (err) {
      this.log.error(`Poll failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.polling = false;
    }
  }
}
