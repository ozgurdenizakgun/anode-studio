// Starts a launcher of an unpacked zip and checks every file it serves: node offline/check.mjs <folder>
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { join, relative, sep } from 'node:path';
const dir = process.argv[2], win = process.platform === 'win32';
const p = win ? spawn('cmd.exe', ['/d', '/s', '/c', `""${join(dir, 'Anode Studio (Windows).bat')}""`], { windowsVerbatimArguments: true, env: { ...process.env, ANODE_NO_BROWSER: '1' } })
  : spawn(join(dir, 'Anode Studio (Mac).command'), { env: { ...process.env, ANODE_NO_BROWSER: '1' } });
let out = '';
p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
const fail = (m) => { console.error('FAILED:', m, '\n', out); stop(); process.exit(1); };
const stop = () => { if (win) spawn('taskkill', ['/pid', String(p.pid), '/t', '/f']); else p.kill(); };
let url;
for (let i = 0; i < 150 && !url; i++) { await new Promise((r) => setTimeout(r, 200)); url = out.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]; }
if (!url) fail('no address printed');
const idle = connect(Number(new URL(url).port), '127.0.0.1'); // a silent connection must not block the others
idle.on('error', () => undefined);
const files = [], walk = (d) => readdirSync(d).forEach((f) => { const q = join(d, f); if (statSync(q).isDirectory()) walk(q); else files.push(relative(join(dir, 'app'), q).split(sep).join('/')); });
walk(join(dir, 'app'));
await Promise.all(files.map(async (f) => {
  const r = await fetch(url + f), b = Buffer.from(await r.arrayBuffer());
  if (r.status !== 200 || !b.equals(readFileSync(join(dir, 'app', f)))) fail(`${f}: ${r.status}, ${b.length} bytes`);
  const want = { wasm: 'application/wasm', js: 'text/javascript', css: 'text/css', html: 'text/html; charset=utf-8' }[f.split('.').pop()];
  if (want && r.headers.get('content-type') !== want) fail(`${f}: ${r.headers.get('content-type')}`);
}));
if ((await fetch(url)).status !== 200) fail('/');
for (const bad of ['LICENSE.txt', '..%2fLICENSE.txt', 'tools/serve.pl']) if ((await fetch(url + bad)).status !== 404) fail(`${bad} is served`);
const raw = await new Promise((res) => { const s = connect(Number(new URL(url).port), '127.0.0.1', () => s.write('GET /../LICENSE.txt HTTP/1.1\r\n\r\n')); let t = ''; s.on('data', (d) => { t += d; }); s.on('close', () => res(t)); });
if (!raw.startsWith('HTTP/1.1 404')) fail('path outside app/ is served');
console.log(`ok: ${files.length} files at ${url}`);
idle.destroy(); stop(); setTimeout(() => process.exit(0), 500);
