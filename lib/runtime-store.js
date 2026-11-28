/**
 * Copies the workspace runtime sources into a fresh generation directory so the
 * supervisor can import a fully uncached module graph. This is what makes the
 * Host half reloadable without restarting DSH.
 */
import fs from 'node:fs';
import path from 'node:path';

export function prepareRuntimeCopy({ sourceDir, root, keep = 3, log }) {
  const libSource = path.join(sourceDir, 'lib');
  const entrySource = path.join(libSource, 'host.js');
  if (!fs.existsSync(entrySource)) {
    throw new Error(`运行时源码缺少 lib/host.js：${entrySource}`);
  }
  fs.mkdirSync(root, { recursive: true });
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const dir = path.join(root, id);
  fs.cpSync(libSource, path.join(dir, 'lib'), { recursive: true });

  const dirs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  while (dirs.length > keep) {
    const oldest = dirs.shift();
    try {
      fs.rmSync(path.join(root, oldest), { recursive: true, force: true });
    } catch (error) {
      log?.warn?.(`清理旧运行时目录失败：${error?.message ?? error}`);
    }
  }
  return { id, dir, entry: path.join(dir, 'lib', 'host.js') };
}
