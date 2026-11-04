import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test('development server resolves the client entry and aliases', { timeout: 30000 }, async () => {
  const server = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    env: { ...process.env, NODE_ENV: 'development', PORT: '0', LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '', LIVEKIT_WS_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  try {
    const base = await new Promise<string>((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Development startup timed out')), 20000);
      server.stdout!.on('data', raw => {
        output += raw.toString();
        const match = output.match(/serving on port (\d+)/);
        if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); }
      });
      server.once('error', error => { clearTimeout(timer); reject(error); });
      server.once('exit', code => { clearTimeout(timer); reject(new Error(`Development server exited: ${code}`)); });
    });
    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /src\/main.tsx/);
    const app = await fetch(base + '/src/App.tsx');
    assert.equal(app.status, 200);
    assert.match(await app.text(), /QueryClientProvider/);
  } finally {
    if (server.exitCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
  }
});
