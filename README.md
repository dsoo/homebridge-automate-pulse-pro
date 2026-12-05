# homebridge-automate-pulse-pro

[Homebridge](https://homebridge.io) plugin for **Rollease Acmeda Automate** shades on a
**Pulse Pro** hub. It talks to the hub on your local network, without Matter or the cloud.

> **Unofficial.** Not made, supported or endorsed by Rollease Acmeda. "Automate" is a
> trademark of its owner.

## Features

- Open, close, stop and set the position of each shade
- Position updates when a shade is moved by a remote or the Automate app, if its motor reports them
- Battery level and low-battery warnings
- Shades are found automatically, with their names from the Automate app
- Reconnects by itself

## Requirements

- Homebridge 1.8 or 2.x, on Node.js 22, 24 or 26
- A Pulse Pro hub with a fixed IP address (reserve it in your router). Port 1487 must be reachable
- Shades already set up in the Automate app

Tested with one Pulse Pro hub and battery motors on Homebridge 2.5. Not tested on a Pulse 2
hub, with mains motors, or on Homebridge 1.x.

## Installation

The plugin isn't on npm. From a clone of this repository:

```bash
npm ci
npm pack
npm install -g ./homebridge-automate-pulse-pro-<version>.tgz
```

Use the same Node.js that runs Homebridge. Because the plugin isn't on npm, decline any
"update" the Homebridge page offers for it.

## Configuration

Use the plugin's settings page, or add this to `platforms` in `config.json`:

```json
{
  "platform": "AutomatePulsePro",
  "name": "Automate Pulse Pro",
  "host": "192.168.1.50"
}
```

| Option | Default | Description |
| --- | --- | --- |
| `host` | required | Hub IP address |
| `port` | `1487` | Hub port |
| `pollInterval` | `300` | Seconds between position checks (at least 60) |
| `reversePosition` | `false` | Turn on if open and closed are the wrong way round |
| `exclude` | `[]` | IDs of shades to leave out, as shown in the log |

## Known limits

- Some motors don't report a position. The plugin then assumes the shade reached its target, and says so in the log.
- The hub can stop hearing its motors: shades still move, but positions go stale. Unplug the hub for 30 seconds.
- The hub may drop a connection when another local integration connects. Use one at a time.
- The interface isn't documented by Rollease Acmeda, so a firmware update could break the plugin.

## Development

```bash
npm ci
npm run lint
npm test   # builds, then runs against a simulated hub
```

## Credits

The hub's local interface was learned from
**[Automate Pulse Pro for Home Assistant](https://github.com/IamDan77/Automate-Pulse-Pro-for-Home-Assistant)**
by **IamDan77** (MIT License). This plugin wouldn't exist without it.
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists what was derived from it.

Project setup is adapted from the
[Homebridge plugin template](https://github.com/homebridge/homebridge-plugin-template) (Apache License 2.0).

Written with [Claude Code](https://claude.com/claude-code).

## License

[MIT](LICENSE)
