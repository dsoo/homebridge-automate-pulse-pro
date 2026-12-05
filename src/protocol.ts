// Hub protocol: ASCII "!<3-character ID><body>;" over TCP port 1487. Positions
// are percent closed.
//
// The commands, reply formats and battery voltage ranges come from IamDan77's
// "Automate Pulse Pro for Home Assistant" v2.2.3 (MIT License):
// https://github.com/IamDan77/Automate-Pulse-Pro-for-Home-Assistant/tree/bfe21a37b0210c161dc67196224d5f37484f3044
// See THIRD_PARTY_NOTICES.md.

export type MotorType = 'A' | 'D'; // mains, battery

export type HubMessage =
  | { id: string; type: 'version'; code: string }
  | { id: string; type: 'name'; name: string }
  | { id: string; type: 'position'; closed: number }
  | { id: string; type: 'voltage'; volts: number }
  | { id: string; type: 'ack' }
  | { id: string; type: 'error'; code: string }
  | { id: string; type: 'other'; body: string };

export const DISCOVER = '!000v?;';
export const HUB_CODE = 'B';

const MESSAGE = /!([A-Za-z0-9]{3})([^!]*)$/;
const NAME = /^!+([A-Za-z0-9]{3})NAME(.*)$/; // names may contain "!"

// Battery packs: [use when above, empty, full] in volts.
const PACKS = [[8.8, 9.6, 12.6], [5.0, 6.4, 8.4]] as const;

export function isMotor(code: string): code is MotorType {
  return code === 'A' || code === 'D';
}

export function parseMessage(raw: string): HubMessage | null {
  const text = raw.trim();
  const named = NAME.exec(text);
  if (named) {
    return { id: named[1].toUpperCase(), type: 'name', name: named[2].trim() };
  }
  const match = MESSAGE.exec(text);
  if (!match) {
    return null;
  }
  const id = match[1].toUpperCase();
  const body = match[2];
  let m: RegExpExecArray | null;
  if ((m = /^v([A-Z])/.exec(body))) {
    return { id, type: 'version', code: m[1] };
  }
  if ((m = /^r(\d{1,3})/.exec(body))) {
    return { id, type: 'position', closed: Math.min(100, Number(m[1])) };
  }
  if ((m = /^pVc(\d+)/.exec(body))) {
    return { id, type: 'voltage', volts: Number(m[1]) / 100 };
  }
  if (/^(?:[ocs]|m\d{1,3}),R/.test(body)) {
    return { id, type: 'ack' };
  }
  if (/^E[a-z]{2}/.test(body)) {
    return { id, type: 'error', code: body.slice(0, 3) };
  }
  return { id, type: 'other', body };
}

// Open and closed have their own commands: "m" only reaches 01-99.
export function moveAction(openPercent: number, reverse = false): string {
  const open = Math.max(0, Math.min(100, Math.round(openPercent)));
  if (open === 100) {
    return 'o';
  }
  if (open === 0) {
    return 'c';
  }
  return `m${String(reverse ? open : 100 - open).padStart(2, '0')}`;
}

export function batteryPercent(volts: number): number | null {
  const pack = PACKS.find(([above]) => volts > above);
  if (!pack) {
    return null;
  }
  const [, empty, full] = pack;
  return Math.max(0, Math.min(100, Math.round(((volts - empty) / (full - empty)) * 100)));
}

// HomeKit names: letters, numbers, spaces and apostrophes, starting and ending alphanumeric.
export function homekitName(name: string, id: string): string {
  const clean = name
    .replace(/[^\p{L}\p{N} ']/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .slice(0, 60)
    .trim();
  return clean || `Shade ${id}`;
}
