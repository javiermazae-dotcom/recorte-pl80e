/**
 * Puente entre la interfaz (app.js clásico) y las API nativas de Tauri v2.
 * Vite empaqueta este módulo (y sus dependencias de @tauri-apps/*) en dist/.
 * En un navegador normal (npm run dev sin Tauri) isTauri es false y la interfaz
 * usa los fallbacks web (input de archivo y descarga por anchor).
 */
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile, writeFile } from '@tauri-apps/plugin-fs';

const isTauri = typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__;

/**
 * Registra el oyente de arrastrar y soltar nativo (archivos desde el Explorador).
 * Tauri v2 entrega payloads: enter { paths, position }, over { position },
 * drop { paths, position }, leave.
 */
function onDragDrop(handler) {
  if (!isTauri || typeof handler !== 'function') return Promise.resolve(false);
  return getCurrentWebview()
    .onDragDropEvent((event) => {
      try {
        handler(event.payload);
      } catch (error) {
        console.warn('[Tauri] Error gestionando arrastrar y soltar:', error);
      }
    })
    .then(() => true)
    .catch((error) => {
      console.warn('[Tauri] Arrastrar y soltar nativo no disponible:', error);
      return false;
    });
}

window.__RECORTE_TAURI__ = Object.freeze({
  isTauri,
  invoke,
  openDialog(options) {
    return open(options);
  },
  saveDialog(options) {
    return save(options);
  },
  readFile(path) {
    return readFile(path);
  },
  writeFile(path, bytes) {
    return writeFile(path, bytes);
  },
  onDragDrop,
});

// Avisa a app.js de que el puente ya está listo (puede evaluarse después de
// app.js si el navegador ejecuta antes los scripts clásicos diferidos).
window.dispatchEvent(new Event('recorte-tauri-ready'));
