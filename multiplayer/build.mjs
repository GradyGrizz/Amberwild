import {mkdir, readFile, writeFile} from 'node:fs/promises';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('const modules = Object.create(null);');
const end = html.indexOf('modules["ai.ts"]', start);
if (start < 0 || end < 0) throw new Error('Could not find the shared game rules in index.html.');
await mkdir(new URL('./generated/', import.meta.url), {recursive: true});
await writeFile(new URL('./generated/engine.mjs', import.meta.url),
  html.slice(start, end) + '\nexport const { "rules.ts": rules, "board.ts": boards, "engine.ts": engine } = modules;\n');
