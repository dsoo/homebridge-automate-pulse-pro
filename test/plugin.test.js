import assert from 'node:assert/strict';
import { once } from 'node:events';
import { afterEach, beforeEach, test } from 'node:test';
import { PulseHub } from '../dist/hub.js';
import { batteryPercent, homekitName, moveAction, parseMessage } from '../dist/protocol.js';
import { Shade } from '../dist/shade.js';
import { FakeHub } from './fake-hub.js';

const log = { debug() {}, info() {}, warn() {}, error(m) {
  throw new Error(m); 
} };
const timings = {
  connect: 500, commandGap: 2, reply: 100, position: 150,
  discoverQuiet: 120, discoverMax: 600, afterCommand: 10, reconnectMin: 40, reconnectMax: 200,
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => {
  const end = Date.now() + ms; while (!fn()) {
    if (Date.now() > end) {
      assert.fail('timed out');
    } await sleep(5); 
  } 
};

let fake, hub;
beforeEach(async () => {
  fake = new FakeHub(); await fake.listen(); hub = new PulseHub({ host: '127.0.0.1', port: fake.port, log, timings }); 
});
afterEach(async () => {
  hub.stop(); await fake.close(); 
});
const ready = async () => {
  hub.start(); return (await once(hub, 'ready'))[0]; 
};
const makeShade = (id, extra = {}) => {
  const s = new Shade({ id, name: id, hub, log, followUps: [40, 120, 250], debounce: 20, ...extra });
  hub.on('position', (i, c) => i === id && s.onPosition(c));
  return s;
};
const moves = () => fake.received.filter((m) => /^!...(o|c|s|m\d\d)$/.test(m));

test('parses hub replies', () => {
  assert.deepEqual(parseMessage('!AAAr100b000,R48'), { id: 'AAA', type: 'position', closed: 100 });
  assert.deepEqual(parseMessage('!!AAApVc01038,R62'), { id: 'AAA', type: 'voltage', volts: 10.38 });
  assert.deepEqual(parseMessage('!BR1vB10'), { id: 'BR1', type: 'version', code: 'B' });
  assert.deepEqual(parseMessage('!AAAvD14'), { id: 'AAA', type: 'version', code: 'D' });
  assert.deepEqual(parseMessage('!AAAo,R88'), { id: 'AAA', type: 'ack' });
  assert.deepEqual(parseMessage('!AAAEnl'), { id: 'AAA', type: 'error', code: 'Enl' });
  assert.deepEqual(parseMessage('!AAANAMEDen'), { id: 'AAA', type: 'name', name: 'Den' });
  assert.equal(parseMessage('noise'), null);
});

test('move commands, including reversed', () => {
  assert.deepEqual([0, 100, 25, 99, 1].map((p) => moveAction(p)), ['c', 'o', 'm75', 'm01', 'm99']);
  assert.equal(moveAction(25, true), 'm25');
});

test('battery and names', () => {
  assert.equal(batteryPercent(10), 13);
  assert.equal(batteryPercent(12.9), 100);
  assert.equal(batteryPercent(0), null);
  assert.equal(homekitName('Den (Left)!', 'BBB'), 'Den Left');
  assert.equal(homekitName('!!', 'BBB'), 'Shade BBB');
});

test('discovers shades and leaves out the hub itself', async () => {
  const shades = await ready();
  assert.deepEqual(shades.map((s) => [s.id, s.name]), [['AAA', 'Study'], ['BBB', 'Den (Left)!'], ['CCC', 'Attic']]);
  assert.deepEqual(moves(), []);
});

test('reads split and duplicate position replies; null when a shade is silent', async () => {
  await ready();
  assert.deepEqual(await Promise.all(['AAA', 'BBB', 'CCC'].map((i) => hub.queryPosition(i))), [100, 100, null]);
  const n = fake.received.length;
  await Promise.all([hub.queryPosition('AAA'), hub.queryPosition('AAA')]);
  assert.equal(fake.received.length, n + 1);
});

test('moves, then settles on the reported position', async () => {
  await ready();
  fake.travel = 60;
  const s = makeShade('AAA');
  s.setTarget(40); s.setTarget(50); s.setTarget(75);
  assert.equal(s.direction, 1);
  await until(() => !s.moving);
  assert.deepEqual([s.position, s.target], [75, 75]);
  assert.deepEqual(moves(), ['!AAAm25']);
});

test('settles where the shade stopped if it never reaches the target', async () => {
  await ready();
  const s = makeShade('AAA');
  fake.shades.get('AAA').closed = 60;
  fake.travel = 10_000;
  s.setTarget(100);
  await until(() => !s.moving);
  assert.deepEqual([s.position, s.target], [40, 40]);
});

test('assumes the target when a shade does not report', async () => {
  await ready();
  const s = makeShade('CCC');
  s.setTarget(100);
  await until(() => !s.moving);
  assert.equal(s.position, 100);
  assert.deepEqual(moves(), ['!CCCo']);
});

test('a new target replaces the one in progress', async () => {
  await ready();
  fake.travel = 80;
  const s = makeShade('BBB');
  s.setTarget(100);
  await until(() => moves().length === 1);
  s.setTarget(0);
  await until(() => !s.moving);
  assert.equal(s.target, 0);
  assert.deepEqual(moves(), ['!BBBo', '!BBBc']);
});

test('follows a remote control', async () => {
  await ready();
  const s = makeShade('AAA');
  fake.push('!AAAr030b180,R62;');
  await until(() => s.position === 70);
  assert.deepEqual([s.target, s.moving], [70, false]);
});

test('stops on hold', async () => {
  await ready();
  fake.travel = 10_000;
  const s = makeShade('AAA');
  s.setTarget(100);
  await until(() => moves().length === 1);
  fake.shades.get('AAA').closed = 45;
  await s.hold();
  assert.deepEqual([s.position, s.target, s.moving], [55, 55, false]);
  await sleep(300);
  assert.deepEqual(moves(), ['!AAAo', '!AAAs']);
});

test('reconnects after a drop without resending anything', async () => {
  await ready();
  const s = makeShade('AAA');
  s.setTarget(100);
  await until(() => !s.moving);
  fake.drop();
  await once(hub, 'disconnected');
  assert.equal(hub.connected, false);
  assert.equal(await hub.queryPosition('AAA'), null);
  s.setTarget(0);
  await until(() => !s.moving);
  assert.equal(s.position, 100);
  await once(hub, 'ready');
  assert.equal(fake.connections, 2);
  assert.deepEqual(moves(), ['!AAAo']);
});

test('a hub that accepts but never answers is retried, then recovers', async () => {
  fake.mute = true;
  hub.start();
  await until(() => fake.connections >= 2, 4000);
  assert.equal(hub.connected, false);
  fake.mute = false;
  await once(hub, 'ready');
});

test('survives junk', async () => {
  await ready();
  fake.push('ÿþ;;;!;!!!;' + 'x'.repeat(6000) + ';!AAAr020b000;');
  const s = makeShade('AAA');
  await until(() => s.position === 80);
});

test('finishes early when the shade stops short of the target', async () => {
  await ready();
  const s = makeShade('AAA', { followUps: [5000], stillTime: 100 });
  fake.travel = 10_000;
  s.setTarget(10);
  await until(() => moves().length === 1);
  fake.push('!AAAr093b000,R7C;!AAAr093b000,R7C;');
  await until(() => s.position === 7);
  assert.equal(s.moving, true, 'a duplicate reply does not end the move');
  await sleep(120);
  fake.push('!AAAr093b000,R7C;');
  await until(() => !s.moving);
  assert.deepEqual([s.position, s.target], [7, 7]);
});

test('waits for a shade that is slow to start', async () => {
  await ready();
  const s = makeShade('AAA', { followUps: [5000], stillTime: 50 });
  fake.travel = 10_000;
  s.setTarget(100);
  await until(() => moves().length === 1);
  for (let i = 0; i < 3; i++) {
    fake.push('!AAAr100b000,R7C;'); await sleep(70); 
  }
  assert.equal(s.moving, true);
  fake.push('!AAAr000b000,R7C;');
  await until(() => !s.moving);
  assert.equal(s.position, 100);
});

test('keeps going while the position is still changing', async () => {
  await ready();
  const s = makeShade('AAA', { followUps: [5000], stillTime: 50 });
  fake.travel = 10_000;
  s.setTarget(100);
  await until(() => moves().length === 1);
  for (const closed of ['090', '070', '050', '030']) {
    fake.push(`!AAAr${closed}b000,R7C;`); await sleep(70); 
  }
  assert.deepEqual([s.moving, s.position, s.target], [true, 70, 100]);
  s.dispose();
});
