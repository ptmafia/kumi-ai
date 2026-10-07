"use strict";
// 见 package.json：不做任何事，不联网
const noop = () => undefined;
const api = { init: noop, captureException: noop, captureMessage: noop, setTag: noop, setUser: noop, flush: async () => true, close: async () => true };
module.exports = api;
module.exports.default = api;
