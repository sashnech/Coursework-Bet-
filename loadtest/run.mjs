/**
 * запуск навантажувального тесту проти docker-розгортання (docker-compose.prod.yml):
 *  1) на час тесту API перезапускається з вищим лімітом запитів,
 *     бо всі віртуальні користувачі k6 йдуть з однієї IP, і без цього тест міряв би
 *     захист від флуду, а не продуктивність
 *  2) k6 крутиться в контейнері в мережі розгортання (запити йдуть через nginx і HTTPS)
 *  3) після тесту API повертається до звичайного ліміту
 * параметри (env): VUS (200), HOLD (3m), PLAYERS (40).
 * результати: loadtest/results/summary.txt і summary.json
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const compose = ['compose', '-f', resolve(root, 'docker-compose.prod.yml')];
const run = (args, env = {}) => {
  const r = spawnSync('docker', args, { stdio: 'inherit', cwd: root, env: { ...process.env, ...env } });
  return r.status ?? 1;
};
const waitHealthy = () => {
  for (let i = 0; i < 60; i++) {
    const r = spawnSync('docker', [...compose, 'ps', 'api', '--format', '{{.Health}}'], { cwd: root, encoding: 'utf8' });
    if (r.stdout.trim() === 'healthy') return;
    spawnSync(process.platform === 'win32' ? 'timeout' : 'sleep', process.platform === 'win32' ? ['/t', '3', '/nobreak'] : ['3'], { stdio: 'ignore', shell: true });
  }
  throw new Error('API не перейшов у стан healthy');
};

mkdirSync(resolve(root, 'loadtest/results'), { recursive: true });
console.log('[loadtest] API з підвищеним лімітом запитів на час тесту');
run([...compose, 'up', '-d', 'api'], { THROTTLE_LIMIT: '1000000' });
waitHealthy();

let code = 1;
try {
  code = run([
    'run', '--rm', '--network', 'bet-prod_default',
    '-v', `${resolve(root, 'loadtest')}:/scripts:ro`,
    '-v', `${resolve(root, 'loadtest/results')}:/results`,
    '-e', `VUS=${process.env.VUS ?? 200}`,
    '-e', `HOLD=${process.env.HOLD ?? '3m'}`,
    '-e', `PLAYERS=${process.env.PLAYERS ?? 40}`,
    'grafana/k6:latest', 'run', '--quiet', '/scripts/load.js',
  ]);
} finally {
  console.log('[loadtest] повернення звичайного ліміту запитів');
  run([...compose, 'up', '-d', 'api']);
}
process.exit(code);
