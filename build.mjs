// SceneSlot build — turns the modular dev sources into one self-contained
// index.html that runs by double-clicking, over file://, with no server and no
// network. Dev experience stays modular (index.dev.html + js/*.js, tested by
// node test/run.mjs); this script produces the distributable.
import { readFileSync, writeFileSync } from 'node:fs';

const ROOT = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');

// Strip module syntax. All cross-file references resolve because we concatenate
// into one IIFE scope, so the imports/exports are pure noise after bundling.
function stripModule(src) {
  return src
    .replace(/^\s*import\s+[^;]*?;\s*$/gm, '')
    .replace(/^export\s+(const|let|var|function|class)\b/gm, '$1')
    .replace(/^export\s+default\s+/gm, '')
    .replace(/^export\s*\{[\s\S]*?\};?\s*$/gm, '')
    .trim();
}

// Dependency order: leaves first, app last.
const MODULES = ['js/engine.js', 'js/parse.js', 'js/license.js', 'js/ics.js', 'js/samples.js', 'js/app.js'];

const bundle = MODULES.map((m) => `// ===== ${m} =====\n${stripModule(read(m))}`).join('\n\n');
const css = read('css/styles.css');

let html = read('index.dev.html');

// NOTE: replacements must be FUNCTIONS, not strings — the bundle/css contain
// literal "$" sequences that String.replace() would interpret as $&, $1, etc.
html = html.replace(
  /<link rel="stylesheet" href="css\/styles\.css">/,
  () => `<style>\n${css}\n</style>`,
);
html = html.replace(
  /<script type="module" src="js\/app\.js"><\/script>/,
  () => `<script>\n(function(){\n"use strict";\n${bundle}\n})();\n</script>`,
);
html = html.replace('<head>', '<head>\n<!-- Built by build.mjs — edit index.dev.html + js/*.js, then run: node build.mjs -->');

writeFileSync(new URL('index.html', ROOT), html);
console.log(`Built index.html — ${(html.length / 1024).toFixed(1)} KB, self-contained, file://-ready.`);
