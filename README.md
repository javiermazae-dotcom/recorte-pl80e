# RecortePL80E · Etiquetas Vinted listas para tu térmica

Aplicación de escritorio para **Windows** (Tauri v2 + WebView2) que recorta automáticamente las etiquetas de envío de Vinted/InPost a partir de sus PDFs, las orienta para una impresora térmica **PL80E de 100 × 150 mm** y las **envía directamente a la cola de impresión de Windows**. También permite guardar el recorte en PDF o en ZIP con el diálogo nativo.

Todo el procesado ocurre en tu equipo: **no hay servidor, ni cuentas, ni subidas y no hace falta internet**. Las librerías de PDF (`pdf.js`, `pdf-lib` y `JSZip`) viajan dentro de la propia aplicación.

---

## Descargar e instalar (Windows 10/11)

Descarga los archivos desde la página de **Releases**:

<https://github.com/javiermazae-dotcom/recorte-pl80e/releases/latest>

| Archivo | Qué es |
| --- | --- |
| **`RecortePL80E_Setup.exe`** | Instalador NSIS recomendado. Instala en tu carpeta de usuario (sin permisos de administrador), crea el acceso directo en el Menú Inicio (carpeta **RecortePL80E**) y registra el desinstalador en *Aplicaciones instaladas* de Windows. |
| **`RecortePL80E_Portable.exe`** | Ejecutable portable: no instala nada, se abre con doble clic. Necesita el runtime **WebView2** (incluido en Windows 11 y en Windows 10 actualizado). |

1. Ejecuta `RecortePL80E_Setup.exe` y sigue el asistente.
2. Abre **RecortePL80E** desde el Menú Inicio.
3. Para actualizar, instala el `RecortePL80E_Setup.exe` de la versión nueva encima de la anterior.
4. Para desinstalar, usa *Configuración → Aplicaciones → Aplicaciones instaladas → RecortePL80E → Desinstalar*.

> Si tenías instalada la versión anterior tipo PWA en `%LOCALAPPDATA%\RecortePL80E` con sus accesos directos antiguos, puedes borrar esa carpeta y esos accesos directos a mano: esta versión ya no usa servidor local, service worker ni navegador externo.

### Si Windows muestra «Windows protegió su PC» (SmartScreen)

Los ejecutables no están firmados con un certificado de código de pago, así que SmartScreen puede avisar la primera vez. Pulsa **Más información** → **Ejecutar de todas formas**. El código fuente completo y el flujo de compilación están en este repositorio y en `.github/workflows/release.yml`; la Release se genera automáticamente en GitHub Actions a partir de ellos.

### Funcionamiento sin conexión

- La app funciona **100 % sin internet desde el primer arranque**: `pdf.js` (incluidos `cmaps` y `standard_fonts`), `pdf-lib` y `JSZip` se empaquetan en el ejecutable por `scripts/prepare-vendor.mjs` (no se descargan de ninguna CDN).
- No hay peticiones a servidores externos, ni analítica, ni cookies, ni comprobaciones de actualización.
- La única descarga posible es la del runtime **WebView2** por parte del instalador si el sistema no lo trae ya; es un componente de Windows y se instala una sola vez.

---

## Configuración de la PL80E

1. Conecta la PL80E por USB, enciéndela e instala su **controlador de Windows** (el que reconoce la impresora como cola de impresión, por ejemplo `PL80E` o `PL80E (1)`). **No hace falta Zadig ni el driver WinUSB.**
2. Usa papel de **100 × 150 mm** con **hueco (gap) de 2 mm**.
3. En la app elige la impresora en el desplegable **Impresora** (se detecta y preselecciona la PL80E automáticamente) y el modo de envío:

| Modo | Cómo funciona | Cuándo usarlo |
| --- | --- | --- |
| **Directo TSPL** (recomendado, por defecto) | Cada etiqueta se rasteriza a **800 × 1200 px** (203 ppp, 1 bit, umbral 176) y se envía en bruto (**RAW**) a la cola de la PL80E con `SIZE 100 mm, 150 mm`, `GAP 2 mm, 0`, `CLS`, `BITMAP 0,0,100,1200,0,…` y `PRINT 1`. El tamaño y el hueco van en el propio trabajo: no depende de las preferencias de papel del controlador. Sin diálogos. | Uso normal: imprime a 100 × 150 mm directamente. |
| **PDF silencioso** | Genera el PDF recortado (una etiqueta por página si hay varias) y lo entrega al controlador de Windows mediante el verbo `printto` del shell. | Controladores que prefieran recibir un PDF. Configura en *Preferencias de impresión* de Windows el papel **100 × 150 mm**, **márgenes: ninguno** y sin escalado. |

- Si acabas de conectar o instalar la impresora, pulsa el botón de **actualizar** junto al desplegable.
- Con varias etiquetas se envía **un trabajo por etiqueta** y se muestra el progreso en el panel de estado.

---

## Cómo se usa

1. **Carga los PDFs**: pulsa **Elegir PDFs**, arrástralos desde el Explorador de Windows a cualquier punto de la ventana o al botón **Añadir**. Se admiten PDFs de varias páginas: cada página se convierte en una etiqueta del lote.
2. **Revisa la vista previa**:
   - **A4 original**: página completa con el recorte atenuado fuera, marco turquesa y, si existe, la línea discontinua azul de la zona «Reference».
   - **Etiqueta final**: resultado exacto que se imprimirá o guardará.
3. **Elige el modo de corte**:
   - **Exterior completo**: recorta el marco negro detectado (o el marco A4 de reserva) con 0,5 pt de margen. Es el modo por defecto.
   - **Sin Reference**: recorta desde la línea divisoria interior (`x = 172,22 pt`) hasta el borde derecho del marco, conservando el alto.
   - **Manual**: mueve los sliders **X / Y / Ancho / Alto** en puntos PDF. Al tocar un slider se pasa a modo manual.
4. **Orientación**: la app decide sola el giro para que la etiqueta quede vertical (100 × 150 mm). **Girar 90°** aplica un giro manual acumulativo; mientras haya giro manual aparece **Volver a auto**. **Restablecer** recupera el recorte «Exterior completo» y el giro automático.
5. **Lote**: la lista «Etiquetas cargadas» permite seleccionar, quitar o añadir más etiquetas. Con varias, el botón pasa a **Imprimir lote en PL80E** y la descarga a **Guardar ZIP**.
6. **Salida**:
   - **Imprimir en PL80E**: envía las etiquetas a la cola seleccionada en el modo elegido, sin abrir el diálogo de impresión.
   - **Guardar PDF / Guardar ZIP**: abre el diálogo nativo de guardado de Windows y escribe el archivo donde elijas.

Los controles de ajuste se bloquean mientras hay una tarea en curso (analizar, generar, imprimir o guardar).

### Detección del marco (motor vectorial)

- La detección es **vectorial** con `pdf.js` (`getOperatorList()`): busca lazos cerrados o rectángulos formados por cuatro trazos independientes, aplicando las transformaciones (CTM) de la página y los Form XObjects.
- Un marco es válido si mide aproximadamente **400–450 × 260–310 pt**, tiene relación de aspecto **1,45–1,55**, cubre al menos el **88 %** de su caja y está dentro de la página. Al ganador se le añade **0,5 pt** de margen.
- La divisoria interior «Reference» se busca cerca de `x = 172,22 pt`; si no aparece, se usa ese valor esperado para el modo «Sin Reference».
- Si no hay marco vectorial pero la página es **A4** (595,28 × 841,89 pt), se aplica el marco de reserva `x = 85,29`, `y = 36,25`, `ancho = 424,70`, `alto = 283,30 pt`. En otras páginas sin marco se recorta la página completa para ajustar a mano.
- El recorte se hace con `pdf-lib` fijando `MediaBox`, `CropBox`, `BleedBox`, `TrimBox` y `ArtBox`, sin rasterizar: los códigos de barras y el texto siguen siendo nítidos en el PDF guardado.
- **Giro automático**: si el recorte queda más ancho que alto se aplica `(base + 270) % 360`; si ya es vertical se conserva la rotación base.

### Archivos generados

- **Una etiqueta**: `nombre_PL80E.pdf`.
- **Varias etiquetas**: `etiquetas_PL80E.zip` con `00_todas_las_etiquetas_PL80E.pdf` (lote combinado) y un PDF por etiqueta (`NN_nombre_PL80E.pdf`, con `_p1`, `_p2`… si el PDF original tenía varias páginas).

### Impresión directa (implementación)

- **TSPL RAW** (`src-tauri/src/printing.rs`): `OpenPrinterW` → `StartDocPrinterW` con tipo de datos `RAW` → `WritePrinter` por lotes → `EndDocPrinter` → `ClosePrinter`. El trabajo TSPL lo construye el frontend con el mismo motor (`buildTsplParts`, `tsplJobBytes`) y se envía como bytes; el backend no recompone la imagen.
- **PDF silencioso**: guarda el PDF en un archivo temporal y lanza el verbo `printto` con el nombre de la impresora mediante `ShellExecuteW`; el temporal se borra pasados unos minutos.
- **Impresoras**: `listar_impresoras` usa `EnumPrintersW` (nivel 4, impresoras locales y conexiones) y `GetDefaultPrinterW`, y marca la PL80E por nombre normalizado (`PL80E`, `PL80-E`, `PL80E (1)`…).
- **Diálogos y archivos**: `tauri-plugin-dialog` (abrir/guardar) y `tauri-plugin-fs` (leer/escribir); el arrastrar y soltar usa el evento nativo `onDragDropEvent` de la ventana Tauri.
- En sistemas que no son Windows el backend devuelve un aviso claro: la app sigue recortando y permite guardar PDF/ZIP, pero no imprime directamente.

---

## macOS y Linux

La compilación oficial y el flujo de Releases son solo para **Windows** (la impresión directa usa la API Winspool de Windows). El frontend es multiplataforma: en macOS o Linux se puede ejecutar en desarrollo (`npm run dev`) para recortar y descargar PDF/ZIP, o compilar una shell Tauri propia; en esos sistemas la app mostrará que la impresión directa solo está disponible en Windows.

---

## Desarrollo y compilación desde el código fuente

### Requisitos (Windows)

- **Node.js** 20.19+ o 22+ (el flujo de CI usa Node 22) y npm.
- **Rust estable** instalado con [rustup](https://rustup.rs).
- **Visual Studio Build Tools** con la carga de trabajo *Desarrollo para el escritorio con C++* y el **Windows SDK** (enlazador de MSVC).
- Runtime **WebView2** (ya viene con Windows 11 y Windows 10 actualizado; si falta, el instalador NSIS lo descarga).
- Para generar el instalador, Tauri descarga automáticamente NSIS si no está presente.

### Puesta en marcha

```powershell
npm install
npm run dev            # solo interfaz en el navegador: http://localhost:1420 (sin impresión directa)
npm run desktop:dev    # app de escritorio Tauri en modo desarrollo
```

- `npm run prepare:vendor` copia `pdfjs-dist`, `pdf-lib` y `jszip` desde `node_modules` a `public/vendor/` (se ejecuta solo en `predev` y `prebuild`; la carpeta está ignorada por Git).
- En el navegador (`npm run dev`) la app funciona en modo reducido: los diálogos nativos, el arrastrar y soltar de Tauri y la impresión directa no están disponibles; se usan el `<input type="file">` y la descarga con enlace.

### Compilar la app y el instalador

```powershell
npm run build                                 # frontend a dist/ (Vite)
npm run desktop:build -- --bundles nsis       # ejecutable release + instalador NSIS
```

Resultados:

- Ejecutable portable: `src-tauri/target/release/RecortePL80E.exe`
- Instalador NSIS: `src-tauri/target/release/bundle/nsis/RecortePL80E_<versión>_x64-setup.exe`

### Publicar una Release

El flujo `.github/workflows/release.yml` se dispara al subir un tag `v*` (y también a mano con *workflow_dispatch*, que solo sube los archivos como artefacto de la ejecución):

1. Actualiza la versión en `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `APP_VERSION` en `app.js` y el pie de `index.html`.
2. Confirma los cambios y sube el tag:

   ```powershell
   git tag v1.2.0
   git push origin main --tags
   ```

3. GitHub Actions (Windows) ejecuta `npm ci`, `npm run desktop:build -- --bundles nsis`, copia el instalador NSIS como **`RecortePL80E_Setup.exe`** y el ejecutable como **`RecortePL80E_Portable.exe`**, y crea la Release `RecortePL80E <tag>` con ambos archivos adjuntos.

### Estructura del proyecto

| Archivo / carpeta | Descripción |
| --- | --- |
| `index.html` | Interfaz, sprite SVG de iconos y carga de las librerías locales de `vendor/`. |
| `styles.css` | Tema oscuro responsive, estilos de la tarjeta de impresión y de los selectores. |
| `app.js` | Motor puro (detección, recorte, orientación, TSPL, ZIP) + interfaz, vista previa, diálogos nativos e impresión. |
| `src/tauri-bridge.js` | Puente ES module con las API de Tauri v2 (`invoke`, diálogos, fs, arrastrar y soltar) expuesto en `window.__RECORTE_TAURI__`. |
| `scripts/prepare-vendor.mjs` | Copia las librerías de PDF desde `node_modules` a `public/vendor/` antes de desarrollar/compilar. |
| `vite.config.mjs` | Configuración de Vite (puerto 1420, `dist/`, inyección de `app.js` como script clásico). |
| `src-tauri/` | Proyecto Rust/Tauri: `Cargo.toml`, `tauri.conf.json`, `capabilities/default.json`, `icons/` y `src/` (`main.rs`, `lib.rs`, `printing.rs`). |
| `.github/workflows/release.yml` | Compilación en Windows y publicación de la Release con `RecortePL80E_Setup.exe` y `RecortePL80E_Portable.exe`. |
| `icons/` | Iconos de la app e icono `.ico` de Windows. |
| `public/vendor/` | Generado por `prepare:vendor` (no se versiona). |

`app.js` mantiene el motor puro exportado con `module.exports` para poder requerirlo desde Node en pruebas (`require('./app.js')`), además de la API de depuración `window.__recorteDebug` al abrir con `?debug=1`.

---

## Solución de problemas

| Síntoma | Causa probable / solución |
| --- | --- |
| Windows muestra «Windows protegió su PC» | SmartScreen avisa porque el ejecutable no está firmado. Pulsa **Más información** → **Ejecutar de todas formas**. |
| No aparece ninguna impresora en el desplegable | Instala el controlador de Windows de la PL80E, comprueba que la cola de impresión está activa (`services.msc` → *Cola de impresión*) y pulsa el botón de actualizar. |
| «No se pudo abrir la impresora …» | El nombre de la cola cambió o no tienes permisos sobre ella. Actualiza la lista, elige la PL80E correcta y evita seleccionar impresoras compartidas caídas. |
| El modo PDF imprime en A4 o con márgenes | Configura la impresora en *Preferencias de impresión* de Windows: papel **100 × 150 mm**, **márgenes: ninguno**. O usa el modo **Directo TSPL**, que fija el tamaño en el propio trabajo. |
| El modo Directo TSPL imprime borroso, cortado o en blanco | Verifica que la PL80E acepta TSPL y que el papel es de 100 × 150 mm con hueco de 2 mm. Prueba a cargar el rollo de nuevo o usa el modo PDF. |
| «No se han podido cargar las librerías de PDF locales» | La carpeta `vendor/` no se generó o el ejecutable está dañado. Reinstala la app o ejecuta `npm run build`. |
| El marco no se detecta en una etiqueta | La página no es A4 o el marco no tiene las medidas esperadas. Usa el modo **Manual** y comprueba que el PDF sea el original de Vinted. |
| La app no arranca en un Windows antiguo | Necesita **WebView2**; en Windows 10 actualizado suele estar presente. El instalador NSIS intenta descargarlo si falta. Windows 7/8 no están soportados. |
| La descarga no muestra diálogo | Estás en la vista de desarrollo en navegador (`npm run dev`). Los diálogos nativos solo funcionan en la app de escritorio (`npm run desktop:dev` o el instalador). |

---

## Limitaciones conocidas

- Los PDFs cifrados con contraseña no se procesan (se muestra un error comprensible).
- La detección vectorial espera el marco negro estándar de Vinted/InPost (400–450 × 260–310 pt); maquetas muy distintas requieren ajuste manual.
- «Sin Reference» asume la divisoria interior en `x = 172,22 pt`; con otra maqueta usa el modo manual.
- La impresión directa TSPL está calibrada para 203 ppp y 1 bit (800 × 1200 px, `BITMAP` de 100 bytes por fila); otros modelos o firmwares pueden requerir ajustes. La impresión directa solo está disponible en Windows.
- El modo PDF depende de que Windows tenga un controlador/manejador de PDF asociado para el verbo `printto`; el tamaño de papel lo decide el controlador.
- La build oficial solo se publica para Windows x64 mediante NSIS; no hay firma de código ni actualizador automático.

---

## Privacidad y descargo de responsabilidad

- **Sin subidas**: los PDFs se leen en local y nunca salen del equipo. No hay cuentas, analítica ni cookies; el estado vive en memoria y los archivos solo se escriben cuando tú eliges la carpeta en el diálogo nativo.
- **Sin conexión**: las librerías están empaquetadas y no se contacta con ninguna CDN ni servidor.

Proyecto independiente sin ánimo de lucro. **No está afiliado, asociado ni respaldado por Vinted, InPost ni HPRT.** «Vinted», «InPost» y «PL80E» se mencionan únicamente con fines descriptivos e identificativos. Verifica siempre que la etiqueta impresa es legible y cumple los requisitos de tamaño y calidad de tu transportista antes de pegarla en el paquete.
