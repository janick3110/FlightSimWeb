// Bündelt index.html + src/*.js zu einer einzelnen HTML-Datei (per Doppelklick startbar, ohne Webserver).
// Aufruf: node build.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const IMPORT_RE = /^import\s*\{([^}]*)\}\s*from\s*'(\.\/[^']+)';?\s*$/gm;
const THREE_RE = /^import\s*\*\s*as\s*THREE\s*from\s*'three';?\s*$/gm;

const modules = new Map();
const order = [];
function load(file) {
  if (modules.has(file)) return;
  const src = readFileSync(file, 'utf8');
  const deps = [];
  for (const m of src.matchAll(IMPORT_RE)) deps.push({ names: m[1], file: resolve(dirname(file), m[2]) });
  modules.set(file, { src, deps });
  for (const d of deps) load(d.file);
  order.push(file);
}
load(join(root, 'src', 'main.js'));

const id = (file) => '__m_' + file.split(/[\\/]/).pop().replace(/\W/g, '_');
let bundle = "import * as THREE from 'three';\n";
for (const file of order) {
  const { src, deps } = modules.get(file);
  let code = src.replace(THREE_RE, '');
  code = code.replace(IMPORT_RE, (_, names, rel) => {
    const dep = deps.find((d) => d.file === resolve(dirname(file), rel));
    const list = names.split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/\s+as\s+/, ': '));
    return `const { ${list.join(', ')} } = ${id(dep.file)};`;
  });
  const exported = [];
  code = code.replace(/^export\s+(async\s+function|function|class|const|let)\s+(\w+)/gm, (_, kind, name) => { exported.push(name); return `${kind} ${name}`; });
  bundle += `\n// ===== ${file.split(/[\\/]/).pop()} =====\nconst ${id(file)} = (() => {\n${code}\nreturn { ${exported.join(', ')} };\n})();\n`;
}

const html = readFileSync(join(root, 'index.html'), 'utf8');
const tag = '<script type="module" src="src/main.js"></script>';
if (!html.includes(tag)) throw new Error('Script-Tag nicht gefunden');
const single = html.replace(tag, () => `<script type="module">\n${bundle}\n</script>`);
mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'flugsimulator.html'), single);

// Variante ohne Dokumentgerüst (für die Veröffentlichung als Artifact)
const bare = single
  .replace(/<!doctype html>\s*/i, '')
  .replace(/<html[^>]*>\s*/i, '').replace(/<\/html>\s*/i, '')
  .replace(/<head>\s*/i, '').replace(/<\/head>\s*/i, '')
  .replace(/<body>\s*/i, '').replace(/<\/body>\s*/i, '')
  .replace(/<meta charset="utf-8">\s*/i, '').replace(/<meta name="viewport"[^>]*>\s*/i, '');
writeFileSync(join(root, 'dist', 'artifact.html'), bare);
console.log(`OK: ${order.length} Module, ${(single.length / 1024).toFixed(0)} KB -> dist/flugsimulator.html`);
