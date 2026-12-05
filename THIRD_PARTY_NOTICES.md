# Third-party notices

## Automate Pulse Pro for Home Assistant (IamDan77)

<https://github.com/IamDan77/Automate-Pulse-Pro-for-Home-Assistant>, version 2.2.3,
commit [`bfe21a37b021`](https://github.com/IamDan77/Automate-Pulse-Pro-for-Home-Assistant/tree/bfe21a37b0210c161dc67196224d5f37484f3044).

This plugin's knowledge of the Rollease Acmeda hub's local interface comes from that
project's `hub.py` and `const.py`. It isn't an official Rollease Acmeda API. What was
derived from them:

- TCP port 1487, the `!<ID><body>;` message format, and the discovery, name, position,
  voltage, open, close, stop and move commands
- The reply formats, including `Enl` errors, command confirmations and stray leading
  characters, and that positions are percent closed
- Device type codes for battery and mains motors
- Battery voltage ranges
- The approach to query timeouts, follow-up queries, pacing, reconnecting and shades
  that don't report a position

The code was rewritten in TypeScript for Homebridge, not copied line by line.
Behavior was also checked against a Pulse Pro hub. The original license:

```text
MIT License

Copyright (c) 2026 IamDan77

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## homebridge-plugin-template (Homebridge)

<https://github.com/homebridge/homebridge-plugin-template>, Apache License 2.0.

`eslint.config.js`, `tsconfig.json`, the GitHub workflow and the layout of
`package.json` were adapted from this template and modified.
License: <https://www.apache.org/licenses/LICENSE-2.0>.
