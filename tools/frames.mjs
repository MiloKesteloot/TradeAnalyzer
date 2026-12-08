// Record every frame a page paints while loading, to see exactly what a visitor sees
// (blank page, placeholders, layout jumps, the finished page).
//
//   node tools/frames.mjs <page> [--hash "a=TSLA&y=5y"] [--cpu 4] [--net 190000]
//                         [--ms 6000] [--width 1400] [--height 1000] [--out tools/out/frames]
//
// --cpu slows the CPU down by that factor; --net limits download speed (bytes/second, plus 80 ms
// latency). Frames are written as f000_<ms>ms.png, then a final screenshot as final.png.

import fs from 'node:fs';
import path from 'node:path';
import { serve, chrome, sleep, args, OUT } from './lib.mjs';

const a = args();
const page = a._[0] || 'index.html';
const out = path.resolve(a.out || path.join(OUT, 'frames'));
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const server = await serve();
const c = await chrome({ width: +(a.width || 1400), height: +(a.height || 1000) });
if (a.cpu) await c.send('Emulation.setCPUThrottlingRate', { rate: +a.cpu });
if (a.net) {
  await c.send('Network.enable');
  await c.send('Network.emulateNetworkConditions', { offline: false, latency: 80, downloadThroughput: +a.net, uploadThroughput: +a.net });
}
const frames = [];
const t0 = Date.now();
c.on('Page.screencastFrame', p => {
  frames.push({ t: Date.now() - t0, data: p.data });
  c.send('Page.screencastFrameAck', { sessionId: p.sessionId });
});
await c.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
await c.send('Page.navigate', { url: server.url + page + (a.hash ? '#' + a.hash : '') });
await sleep(+(a.ms || 6000));
await c.send('Page.stopScreencast');
frames.forEach((f, i) => fs.writeFileSync(path.join(out, `f${String(i).padStart(3, '0')}_${f.t}ms.png`), Buffer.from(f.data, 'base64')));
await c.screenshot(path.join(out, 'final.png'));
console.log(`${frames.length} frames in ${out}`);
c.close();
server.close();
