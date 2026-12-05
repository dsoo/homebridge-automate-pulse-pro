import net from 'node:net';

// A stand-in for the Pulse Pro: answers like the real one, including
// duplicate position replies and "Enl" from a shade that doesn't answer.
export class FakeHub {
  constructor() {
    this.shades = new Map([
      ['AAA', { name: 'Study', closed: 100, volts: '01052' }],
      ['BBB', { name: 'Den (Left)!', closed: 100, volts: '01172' }],
      ['CCC', { name: 'Attic', closed: 100, volts: '01000', silent: true }],
    ]);
    this.received = [];
    this.sockets = new Set();
    this.mute = false;
    this.connections = 0;
    this.travel = 0; // ms before a moved shade reaches its target
  }

  async listen(port = 0) {
    this.server = net.createServer((socket) => {
      this.connections += 1;
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
      socket.on('error', () => {});
      let buffer = '';
      socket.on('data', (d) => {
        buffer += d.toString('latin1');
        const parts = buffer.split(';');
        buffer = parts.pop();
        for (const p of parts) {
          this.handle(socket, p.trim());
        }
      });
    });
    await new Promise((r) => this.server.listen(port, '127.0.0.1', r));
    this.port = this.server.address().port;
    return this.port;
  }

  handle(socket, msg) {
    this.received.push(msg);
    if (this.mute) {
      return;
    }
    const send = (t) => socket.writable && socket.write(t);
    const id = msg.slice(1, 4);
    const action = msg.slice(4);
    if (msg === '!000v?') {
      send('!BR1vB10;');
      for (const s of this.shades.keys()) {
        send(`!${s}vD14;`);
      }
      send('!SKTvS10;');
      return;
    }
    const shade = this.shades.get(id);
    if (!shade) {
      return send(`!${id}Enl;`);
    }
    if (action === 'NAME?') {
      return send(`!${id}NAME${shade.name};`);
    }
    if (action === 'pVc?') {
      return send(`!!${id}pVc${shade.volts},R62;`);
    }
    if (shade.silent) {
      return send(`!${id}Enl;`);
    }
    if (action === 'r?') {
      const t = `!${id}r${String(shade.closed).padStart(3, '0')}b180,R62;`;
      send(t.slice(0, 5));
      setTimeout(() => send(t.slice(5) + t), 5);
      return;
    }
    const to = action === 'o' ? 0 : action === 'c' ? 100 : /^m\d\d$/.test(action) ? Number(action.slice(1)) : null;
    if (to === null && action !== 's') {
      return;
    }
    send(`!${id}${action},R62;`);
    if (to === null) {
      return;
    }
    const finish = () => {
      shade.closed = to; 
    };
    if (this.travel) {
      setTimeout(finish, this.travel);
    } else {
      finish();
    }
  }

  push(text) {
    for (const s of this.sockets) {
      s.write(text);
    } 
  }
  drop() {
    for (const s of this.sockets) {
      s.destroy();
    } 
  }
  async close() {
    this.drop(); await new Promise((r) => this.server.close(r)); 
  }
}
