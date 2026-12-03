import fs from 'node:fs';
import path from 'node:path';

const src = path.resolve(
  process.cwd(),
  'node_modules',
  '@mlightcad',
  'libredwg-web',
  'wasm',
  'libredwg-web.wasm',
);
const destDir = path.resolve(process.cwd(), 'public', 'wasm');
const dest = path.join(destDir, 'libredwg-web.wasm');

if (!fs.existsSync(src)) {
  console.error('Could not find libredwg-web.wasm at:', src);
  process.exit(1);
}

fs.mkdirSync(destDir, { recursive: true });
fs.copyFileSync(src, dest);
console.log(`Copied libredwg-web.wasm (${(fs.statSync(dest).size / 1024 / 1024).toFixed(2)} MB) -> public/wasm/`);
