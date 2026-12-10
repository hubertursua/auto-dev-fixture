import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

const run = (command: string, args: readonly string[]) =>
  spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 60_000 });

const isIgnoredByPrettier = (path: string): unknown => {
  const prettier = join(root, 'node_modules', 'prettier', 'bin', 'prettier.cjs');
  const info = run(process.execPath, [prettier, '--file-info', path]);
  return (JSON.parse(info.stdout) as { ignored: unknown }).ignored;
};

describe('repository format check: acceptance', () => {
  it('passes with unformatted run files under .auto-dev/ and lists none of them', () => {
    mkdirSync(join(root, '.auto-dev'), { recursive: true });
    const probe = mkdtempSync(join(root, '.auto-dev', 'format-probe-'));
    try {
      writeFileSync(join(probe, 'profile.md'), '#   Profile\n*   one\n\n\n\n*   two\n');
      writeFileSync(join(probe, 'state.json'), '{"step":1,      "done":false}');

      const check = run('npm', ['run', 'format:check']);
      const listed = `${check.stdout}${check.stderr}`
        .split('\n')
        .filter((line) => line.includes('.auto-dev/'));

      expect({ status: check.status, listed }).toEqual({ status: 0, listed: [] });
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  }, 90_000);

  it("still checks the project's own source, test and root files", () => {
    const own = ['src/wallet/wallet.ts', 'test/wallet/wallet.test.ts', 'README.md'];

    expect(own.map((path) => [path, isIgnoredByPrettier(path)])).toEqual(
      own.map((path) => [path, false]),
    );
  }, 90_000);
});
