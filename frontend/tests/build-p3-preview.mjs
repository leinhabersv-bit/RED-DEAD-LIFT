import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const result = await build({
  root,
  envDir: false,
  envPrefix: 'P3_PREVIEW_UNUSED_',
  configFile: false,
  plugins: [react()],
  define: {
    'import.meta.env.VITE_API_MODE': '"real"',
    'import.meta.env.VITE_POSE_DELEGATE': 'undefined',
    'import.meta.env.VITE_POSE_MODEL_URL': 'undefined',
    'import.meta.env.VITE_POSE_WASM_URL': 'undefined',
  },
  build: {
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    modulePreload: false,
    write: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
});

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const outputs = Array.isArray(result) ? result.flatMap(bundle => bundle.output) : result.output;
const scripts = outputs.filter(file => file.type === 'chunk');
const css = outputs.filter(file => file.type === 'asset' && file.fileName.endsWith('.css'));
if (scripts.length !== 1 || scripts[0].imports.length || scripts[0].dynamicImports.length || css.length !== 1) {
  throw new Error('The standalone preview requires exactly one self-contained script and stylesheet.');
}
const output = html
  .replace(/<link rel="icon"[^>]+>\s*/, '')
  .replace(/<link\b[^>]*fonts\.googleapis\.com[^>]*>\s*/g, '')
  .replace(/<link\b[^>]*fonts\.gstatic\.com[^>]*>\s*/g, '')
  .replace(/<script type="module" src="[^"]+"><\/script>/, () =>
    `<script type="module">\n${scripts[0].code.replace(/<\/script/gi, '<\\/script')}\n</script>`)
  .replace('</head>', () => `<style>\n${css[0].source}\n</style>\n</head>`);
const noticePaths = [
  'src/features/assessment/art/Alfa-Slab-One-OFL.txt',
  'src/features/assessment/art/Barlow-Condensed-OFL.txt',
  'src/features/assessment/art/Source-Sans-3-OFL.txt',
  'node_modules/react/LICENSE',
  'node_modules/react-dom/LICENSE',
  'node_modules/scheduler/LICENSE',
  'node_modules/@mediapipe/tasks-vision/LICENSE',
  'node_modules/@mediapipe/tasks-vision/NOTICE',
];
const notices = await Promise.all(noticePaths.map(async path => {
  const license = await readFile(new URL('../' + path, import.meta.url), 'utf8');
  return path + '\n' + license.split(/\r?\n/).map(line => line.trimEnd()).join('\n');
}));
await writeFile(new URL('../../Design_Preview.html', import.meta.url),
  '<!-- Generated from the P3 React application by frontend/tests/build-p3-preview.mjs.\n\n'
  + notices.join('\n\n').replaceAll('-->', '-- >') + '\n-->\n' + output);
