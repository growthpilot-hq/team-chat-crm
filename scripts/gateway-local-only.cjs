// Loaded by the WhatsApp gateway before it starts: listen on this
// computer only (127.0.0.1), so nobody else on the network can reach it.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded by plain node, not by the app
const net = require('node:net');
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, ...rest) {
  if ((typeof port === 'number' || /^\d+$/.test(port)) && typeof rest[0] !== 'string') {
    return listen.call(this, Number(port), '127.0.0.1', ...rest);
  }
  return listen.call(this, port, ...rest);
};
