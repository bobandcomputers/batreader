import { spawn } from 'node:child_process';
import QRCode from 'qrcode';
import { startWebServer, type WebServerOptions } from './server.js';

export function shouldOpenWebBrowser(options: Pick<WebServerOptions, 'lan' | 'lanHttp'> & { open?: boolean }): boolean {
  return options.open !== false && !options.lanHttp;
}

export async function runWebReader(options: WebServerOptions & { open?: boolean; bookId?: string } = {}): Promise<void> {
  if (options.port !== undefined && (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)) throw new Error('Choose a port between 1 and 65535.');
  const host = await startWebServer(options).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      throw new Error(`Port ${options.port ?? 4317} is in use. Stop the other reader with Ctrl+C or choose another port with --port.`);
    }
    throw error;
  });
  console.log(`\nbatreader browser reader\n\n  This computer: ${host.url}\n  Pairing code:  ${host.pairingCode}`);
  for (const url of host.lanUrls) console.log(`  Local network: ${url}`);
  if (host.lanUrls.length) {
    const url = `${host.lanUrls[0]}/#pair=${encodeURIComponent(host.pairingCode)}`;
    const tls = host.lanUrls[0]!.startsWith('https://');
    console.log(tls ? '\nScan to pair your phone (trust your local HTTPS certificate first):\n' : '\nScan to pair your phone:\n');
    console.log(await QRCode.toString(url, { type: 'terminal', small: true }));
    console.log('Keep this QR code private. It grants access to your library.\nThe host must stay awake and both devices must be on the same reachable network.');
  }
  console.log('\nPress Ctrl+C to stop the host and disconnect paired devices.\n');
  if (shouldOpenWebBrowser(options)) {
    const params = new URLSearchParams({ pair: host.pairingCode });
    if (options.bookId) params.set('book', options.bookId);
    const url = `${host.url}/#${params}`;
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open';
    const child = spawn(command, process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => console.log('Open the address above and enter the pairing code.'));
    child.unref();
  }
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void host.close().finally(() => { process.off('SIGINT', stop); process.off('SIGTERM', stop); });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
