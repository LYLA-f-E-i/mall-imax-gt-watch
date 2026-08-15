import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

async function javascriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await javascriptFiles(absolute)));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(absolute);
  }
  return files;
}

const roots = ['src', 'public', 'scripts', 'test', 'test-support'];
const files = [];
for (const root of roots) {
  try {
    files.push(...(await javascriptFiles(path.resolve(root))));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

let failed = false;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status !== 0) failed = true;
}
if (failed) process.exitCode = 1;
else process.stdout.write(`Syntax check passed for ${files.length} JavaScript files.\n`);
