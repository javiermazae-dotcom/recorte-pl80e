#!/usr/bin/env node
/**
 * Copia las librerías de PDF desde node_modules a public/vendor para que la app
 * (y el ejecutable de Tauri) funcione 100 % sin conexión desde el primer arranque.
 *
 * Uso: node scripts/prepare-vendor.mjs  (se ejecuta en predev y prebuild)
 */
import { createRequire } from 'node:module';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'vendor');

function packageDir(name) {
  return dirname(require.resolve(`${name}/package.json`));
}

function copyFile(src, destName) {
  if (!existsSync(src)) throw new Error(`No se encontró el archivo requerido: ${src}`);
  cpSync(src, join(outDir, destName));
}

function copyDir(src, destName) {
  if (!existsSync(src)) throw new Error(`No se encontró el directorio requerido: ${src}`);
  cpSync(src, join(outDir, destName), { recursive: true, force: true });
}

function clean() {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
}

clean();

const pdfjs = packageDir('pdfjs-dist');
copyFile(join(pdfjs, 'build', 'pdf.min.js'), 'pdf.min.js');
copyFile(join(pdfjs, 'build', 'pdf.worker.min.js'), 'pdf.worker.min.js');
copyDir(join(pdfjs, 'cmaps'), 'cmaps');
copyDir(join(pdfjs, 'standard_fonts'), 'standard_fonts');

const pdfLib = packageDir('pdf-lib');
copyFile(join(pdfLib, 'dist', 'pdf-lib.min.js'), 'pdf-lib.min.js');

const jszip = packageDir('jszip');
copyFile(join(jszip, 'dist', 'jszip.min.js'), 'jszip.min.js');

writeFileSync(
  join(outDir, 'VERSIONS.txt'),
  [
    'Librerías locales empaquetadas con RecortePL80E (generadas por scripts/prepare-vendor.mjs)',
    `pdfjs-dist ${require('pdfjs-dist/package.json').version} (Apache-2.0)`,
    `pdf-lib ${require('pdf-lib/package.json').version} (MIT)`,
    `jszip ${require('jszip/package.json').version} (MIT/GPLv3)`,
    '',
  ].join('\n'),
  'utf8',
);

console.log(`[vendor] Librerías locales listas en ${outDir}`);
