import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCAN_DIRS = ['src', 'public/js', 'tests', 'scripts'];

function collectJsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push(full);
    }
  }
  return results;
}

const files = SCAN_DIRS.flatMap((rel) => collectJsFiles(path.join(ROOT, rel)));
let failed = 0;

for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    console.log(`OK  ${path.relative(ROOT, file)}`);
  } catch (err) {
    failed += 1;
    console.error(`ERR ${path.relative(ROOT, file)}`);
    if (err.stderr) console.error(err.stderr.toString());
  }
}

if (failed > 0) {
  console.error(`\nSyntax check failed for ${failed} file(s).`);
  process.exit(1);
}

console.log(`\nAll ${files.length} JavaScript file(s) passed syntax check.`);
