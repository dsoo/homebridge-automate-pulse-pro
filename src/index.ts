import type { API } from 'homebridge';

import { AutomatePulseProPlatform } from './platform.js';
import { PLATFORM_NAME } from './settings.js';

export default (api: API) => {
  api.registerPlatform(PLATFORM_NAME, AutomatePulseProPlatform);
};
