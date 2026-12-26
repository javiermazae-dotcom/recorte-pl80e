import { copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Vite empaqueta el puente con Tauri (src/tauri-bridge.js) y la hoja de estilos.
// app.js se mantiene como script clásico (sin pasar por el bundler) para conservar
// el motor de recorte existente y que los tests de Node puedan hacer require('./app.js').
// Este plugin lo inyecta en index.html y lo copia tal cual a dist/.
function appScriptPlugin() {
  let root = process.cwd();
  let outDir = resolve(root, 'dist');
  return {
    name: 'recorte-app-clasico',
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
    },
    transformIndexHtml: {
      order: 'post',
      handler() {
        return [{ tag: 'script', attrs: { defer: true, src: '/app.js' }, injectTo: 'head' }];
      },
    },
    closeBundle() {
      copyFileSync(resolve(root, 'app.js'), resolve(outDir, 'app.js'));
    },
  };
}

export default defineConfig({
  root: '.',
  publicDir: 'public',
  clearScreen: false,
  plugins: [appScriptPlugin()],
  server: {
    host: 'localhost',
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**', '**/public/vendor/**'],
    },
  },
  build: {
    target: 'chrome105',
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    sourcemap: false,
  },
});
