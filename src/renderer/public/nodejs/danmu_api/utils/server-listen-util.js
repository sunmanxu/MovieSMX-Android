function listenOnce(server, options) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      server.off('error', onError);
    };

    const onError = (error) => {
      cleanup();
      reject(error);
    };

    const onListening = () => {
      cleanup();
      resolve(server.address());
    };

    server.once('error', onError);

    try {
      server.listen(options, onListening);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

function createBinding(address, requestedHost, requestedPort, fallback) {
  if (address && typeof address === 'object') {
    return {
      address: address.address,
      family: address.family,
      port: address.port,
      fallback
    };
  }

  return {
    address: requestedHost,
    family: requestedHost === '::' ? 'IPv6' : 'IPv4',
    port: requestedPort,
    fallback
  };
}

/**
 * MovieSMX 定制：只监听本机回环地址。
 *
 * 原版是 listenOnAllInterfaces（'::' 双栈，等于把 9321 开到局域网），
 * 后果有两个，都是给「别人装一台」添麻烦：
 *   1. Windows 首次运行会弹防火墙授权框，普通用户看着像报错；
 *   2. 同一个 Wi-Fi 下谁都能调这台机器的弹幕接口（默认 token 还是公开值）。
 * 这个服务只有本机的播放器在用，绑 127.0.0.1 就够了。
 * 函数名保持 listenOnAllInterfaces 不变，免得调用方（server.js 里的主服务与代理）到处改。
 */
export async function listenOnAllInterfaces(server, port, options = {}) {
  const address = await listenOnce(server, {
    port,
    host: '127.0.0.1'
  });
  return createBinding(address, '127.0.0.1', port, false);
}

export function formatHostForUrl(host) {
  return String(host).includes(':') ? `[${host}]` : String(host);
}
