# RecortePL80E · Etiquetas Vinted listas para tu térmica

Aplicación **100 % local** (HTML5 + JavaScript vanilla) que recorta automáticamente las etiquetas de envío de Vinted/InPost a partir de sus PDFs, las orienta para una impresora térmica **PL80E de 100 × 150 mm** y permite imprimirlas en el diálogo nativo, enviarlas por **USB directo (WebUSB + TSPL)** o descargarlas en PDF/ZIP.

Los PDFs se procesan íntegramente en tu navegador: **no se sube nada a ningún servidor**.

---

## Instalación en Windows (3 pasos)

Funciona en **Windows 10 y 11** sin permisos de administrador, sin Python y sin Node.

1. En la página de GitHub del proyecto, pulsa el botón verde **`<> Code`** y después **`Download ZIP`**.
2. Extrae todo el contenido del `.zip` en una carpeta (clic derecho sobre el archivo → **Extraer todo…**). No ejecutes el instalador desde dentro del ZIP.
3. Abre la carpeta extraída y haz **doble clic en `Instalar-RecortePL80E.bat`**.

El instalador crea los accesos directos **RecortePL80E** en el Escritorio y en el Menú Inicio, muestra una confirmación y abre la aplicación automáticamente.

### Si Windows muestra «Windows protegió su PC»

Al ejecutar un `.bat` descargado de Internet, SmartScreen puede mostrar el aviso *«Windows protegió su PC»*. Pulsa **Más información** → **Ejecutar de todas formas**.

El instalador no está firmado con un certificado de pago, pero puedes revisar su contenido con cualquier editor de texto: solo usa PowerShell incluido en Windows y copia los archivos del proyecto a tu carpeta de usuario.

### Qué instala y cómo se abre después

- Copia la aplicación en `%LOCALAPPDATA%\RecortePL80E` (`index.html`, `styles.css`, `app.js`, `manifest.json`, `sw.js` e `icons/`).
- Genera allí `lanzar.vbs` y `servidor.ps1`: un servidor local ligero con `HttpListener` en `127.0.0.1` que busca un puerto libre a partir de **8765**, sirve los archivos con sus tipos MIME correctos y se ejecuta **sin ventana de consola**.
- Abre la app en una **ventana limpia** de Microsoft Edge o Google Chrome (`--app=http://127.0.0.1:PUERTO`). Si no encuentra ninguno, la abre en el navegador predeterminado.
- La app envía un latido periódico al servidor: al cerrar la ventana, el servidor se apaga solo en unos segundos (unos 25 s como máximo).
- Para abrirla de nuevo, usa el acceso directo **RecortePL80E** del Escritorio o del Menú Inicio. Volver a ejecutar `Instalar-RecortePL80E.bat` reinstala/actualiza la app.
- La **primera visita necesita conexión a Internet** para descargar las librerías fijadas desde jsDelivr. A partir de ahí el service worker las guarda en caché y la app funciona sin conexión.

### Desinstalar

Ejecuta **`Desinstalar-RecortePL80E.bat`** desde la carpeta extraída del ZIP. Detiene el servidor y las ventanas de la app, elimina `%LOCALAPPDATA%\RecortePL80E` y borra los accesos directos del Escritorio y del Menú Inicio.

---

## Configuración rápida de la PL80E

En el diálogo de impresión del navegador, deja estos ajustes:

| Opción | Valor |
| --- | --- |
| Impresora | **PL80E** (o su driver térmico) |
| Tamaño de papel | **100 × 150 mm** |
| Márgenes | **Ninguno** |
| Escala | **100 %** (sin «ajustar a la página») |
| Cabeceras y pies de página | Desactivados |

La hoja de estilos ya declara `@page { size: 100mm 150mm; margin: 0; }`. Si tu navegador no ofrece el papel de 100 × 150 mm, crea un tamaño personalizado equivalente (4 × 6 in).

---

## macOS y Linux

Incluye el lanzador **`Abrir-Mac-Linux.command`**, que solo necesita **Python 3** (habitualmente ya instalado; en macOS puedes instalarlo con `xcode-select --install`).

Desde Terminal:

```bash
cd /ruta/a/recorte-pl80e
chmod +x Abrir-Mac-Linux.command
./Abrir-Mac-Linux.command
```

También puedes hacer doble clic en el archivo después de darle permiso de ejecución (si macOS lo bloquea, clic derecho → **Abrir**, o ejecútalo desde Terminal). El script busca un puerto libre a partir de 8765 en `127.0.0.1`, inicia `python3 -m http.server` y abre la app en el navegador predeterminado. Mientras la uses, deja la ventana de Terminal abierta; pulsa `Ctrl+C` para detener el servidor.

> Al descargar el ZIP, macOS puede quitar el permiso de ejecución; `chmod +x Abrir-Mac-Linux.command` lo restaura.

---

## Cómo se usa

1. **Carga los PDFs**: arrástralos sobre la zona de carga, pulsa «Elegir PDFs» o suéltalos en cualquier punto de la ventana. Se admiten PDFs de varias páginas: cada página se convierte en una etiqueta del lote.
2. **Revisa la vista previa**:
   - **A4 original**: página completa con el recorte atenuado fuera, marco turquesa y, si existe, la línea discontinua azul de la zona «Reference».
   - **Etiqueta final**: resultado exacto que se imprimirá o descargará.
3. **Elige el modo de corte**:
   - **Exterior completo**: recorta el marco negro detectado (o el marco A4 de reserva) con 0,5 pt de margen. Es el modo por defecto.
   - **Sin Reference**: recorta desde la línea divisoria interior (`x = 172,22 pt`) hasta el borde derecho del marco, conservando el alto.
   - **Manual**: mueve los sliders **X / Y / Ancho / Alto** en puntos PDF. Al tocar un slider se pasa a modo manual.
4. **Orientación**: la app decide sola el giro para que la etiqueta quede vertical (100 × 150 mm). **Girar 90°** aplica un giro manual acumulativo; mientras haya giro manual aparece **Volver a auto**. **Restablecer** recupera el recorte «Exterior completo» y el giro automático.
5. **Lote**: la lista «Etiquetas cargadas» permite seleccionar, quitar o añadir más etiquetas. Con varias, la interfaz cambia a **Imprimir lote en PL80E** y **Descargar ZIP**.
6. **Salida**:
   - **Imprimir en PL80E**: genera el PDF (lote combinado si hay varias etiquetas) y abre el diálogo de impresión nativo.
   - **USB directo**: envía las etiquetas por WebUSB en formato TSPL.
   - **Descargar PDF / Descargar ZIP**: guarda el resultado directamente.

Los botones de ajuste se bloquean mientras hay una tarea en curso (analizar, generar, imprimir o enviar por USB).

### Detección del marco

- La detección es **vectorial** con `pdf.js` (`getOperatorList()`): busca lazos cerrados o rectángulos formados por cuatro trazos independientes, aplicando las transformaciones (CTM) de la página.
- Un marco es válido si mide aproximadamente **400–450 × 260–310 pt**, tiene relación de aspecto **1,45–1,55**, cubre al menos el **88 %** de su caja y está dentro de la página. Al ganador se le añade **0,5 pt** de margen.
- La divisoria interior «Reference» se busca cerca de `x = 172,22 pt`; si no aparece, se usa ese valor esperado para el modo «Sin Reference».
- Si no hay marco vectorial pero la página es **A4** (595,28 × 841,89 pt), se aplica el marco de reserva `x = 85,29`, `y = 36,25`, `ancho = 424,70`, `alto = 283,30 pt`. En otras páginas sin marco se recorta la página completa para ajustar a mano.
- El recorte se hace con `pdf-lib` fijando `MediaBox`, `CropBox`, `BleedBox`, `TrimBox` y `ArtBox`, sin rasterizar: los códigos de barras y el texto siguen siendo nítidos.
- **Giro automático**: si el recorte queda más ancho que alto se aplica `(base + 270) % 360`; si ya es vertical se conserva la rotación base.

### Impresión nativa

Se construye el PDF final y se carga en un iframe oculto mediante un Blob URL; al terminar la carga se llama a `print()`. Si el visor PDF del navegador bloquea la impresión embebida, la app abre el PDF en una pestaña nueva para imprimir con `Ctrl/Cmd + P`. El diálogo y la elección de impresora/papel dependen del navegador.

### USB directo (WebUSB + TSPL)

Disponible en **Chrome o Edge** sobre `127.0.0.1` o `localhost` (contexto seguro). Pulsa **USB directo**, elige la PL80E en el selector del navegador y la app:

1. Reclama la interfaz USB y localiza un endpoint bulk de salida.
2. Renderiza cada etiqueta a **800 × 1200 px (203 ppp)**, la convierte a **1 bit** con umbral **176** (120 000 bytes por etiqueta) y la envía en bloques de 8192 bytes.
3. Envía un trabajo TSPL completo con `SIZE 100 mm, 150 mm`, `GAP 2 mm, 0`, `CLS`, `BITMAP` y `PRINT 1`.

En Windows, para WebUSB la impresora debe usar el driver **WinUSB** (puede instalarse con [Zadig](https://zadig.akeo.ie/)). Si Windows tiene asignado un driver de impresora USB o tu unidad no acepta este conjunto TSPL, usa la impresión nativa o la descarga del PDF.

### Descargas

- **Una etiqueta**: `nombre_PL80E.pdf`.
- **Varias etiquetas**: `etiquetas_PL80E.zip` con `00_todas_las_etiquetas_PL80E.pdf` (lote combinado) y un PDF por etiqueta (`NN_nombre_PL80E.pdf`, con `_p1`, `_p2`… si el PDF original tenía varias páginas).

---

## Privacidad y funcionamiento sin conexión

- **Sin subidas ni backend**: los PDFs se leen con `File.arrayBuffer()` y nunca salen del dispositivo. No hay cuentas, analítica ni cookies para documentos; el estado vive en memoria.
- Las librerías CDN (`pdf-lib@1.17.1`, `pdfjs-dist@3.11.174`, `jszip@3.10.1`) van con versiones fijadas, **SRI** y `crossorigin="anonymous"`.
- El service worker precachea el shell y las librerías; la navegación usa red primero con reserva sin conexión y los recursos propios/jsDelivr usan caché primero. Nunca cachea Blobs ni PDFs del usuario.
- `127.0.0.1` es un contexto seguro: el service worker y WebUSB funcionan sin necesidad de HTTPS.
- Tras la primera carga completa con Internet, todo el flujo (analizar, previsualizar, recortar, descargar, imprimir) funciona sin red.

---

## Estructura del proyecto

| Archivo | Descripción |
| --- | --- |
| `Instalar-RecortePL80E.bat` | Instalador para Windows 10/11 (PowerShell integrado). |
| `Desinstalar-RecortePL80E.bat` | Desinstalador: detiene procesos, borra la app y quita accesos directos. |
| `Abrir-Mac-Linux.command` | Lanzador para macOS/Linux con Python 3 y puerto libre. |
| `index.html` | Interfaz, sprite SVG de iconos y scripts CDN con SRI. |
| `styles.css` | Tema oscuro responsive, estilos de impresión `@page` e iframe oculto. |
| `app.js` | Núcleo puro (detección, recorte, orientación, TSPL, ZIP) + interfaz, vista previa, impresión, WebUSB y PWA. |
| `manifest.json` | Manifiesto PWA (nombre, iconos, colores, modo standalone). |
| `sw.js` | Service Worker (shell + librerías CDN, estrategias de red y caché). |
| `icons/` | Iconos PNG/SVG e `icons/app.ico` para los accesos directos de Windows. |
| `.gitattributes` | Fuerza CRLF en `.bat` y LF en `.command`/`.sh` al clonar o descargar. |
| `README.md` | Este documento. |

Al instalar se generan además `lanzar.vbs` y `servidor.ps1` dentro de `%LOCALAPPDATA%\RecortePL80E`. Para depuración, la app expone `window.__recorteDebug` si se abre con `?debug=1`.

---

## Solución de problemas

| Síntoma | Causa probable / solución |
| --- | --- |
| Windows muestra «Windows protegió su PC» | Es SmartScreen por descargar un `.bat` de Internet. Pulsa **Más información** → **Ejecutar de todas formas**. |
| «Faltan archivos de la aplicación junto al instalador» | Has extraído solo el `.bat` o lo ejecutas desde dentro del ZIP. Extrae el ZIP completo y ejecuta el instalador desde la carpeta extraída. |
| «No se pudo reemplazar/eliminar la carpeta…» | Cierra las ventanas de RecortePL80E y vuelve a intentarlo; si persiste, ejecuta `Desinstalar-RecortePL80E.bat`. |
| No se pudo iniciar el servidor local (puertos 8765–8835 ocupados) | Cierra la instancia anterior desde el acceso directo o reinicia el equipo; también puede ayudar revisar si un antivirus bloquea `HttpListener` en `127.0.0.1`. |
| El acceso directo no abre nada | Espera unos segundos (Edge/Chrome tardan en arrancar) y vuelve a pulsar el acceso directo. Si sigue igual, ejecuta de nuevo `Instalar-RecortePL80E.bat`. |
| «No se han podido cargar las librerías de PDF» | Sin conexión en la primera visita o CDN bloqueada. Conéctate a Internet y pulsa **Reintentar**; después ya funciona sin conexión. |
| El marco no se detecta en una etiqueta | La página no es A4 o el marco no tiene las medidas esperadas. Usa el modo **Manual** y comprueba que el PDF sea el original de Vinted. |
| La impresión sale en A4 | Selecciona la PL80E, papel **100 × 150 mm**, márgenes **Ninguno** y escala **100 %**. |
| WebUSB no aparece o da error de permiso | Usa Chrome/Edge, instala el driver WinUSB (Zadig) y cierra otros programas que tengan abierta la impresora. |
| La impresora no imprime por USB | Comprueba el cable, que el modelo acepte TSPL y el papel de 100 × 150 mm con gap de 2 mm. Como alternativa, usa la impresión nativa. |
| macOS no abre `Abrir-Mac-Linux.command` | Ejecuta `chmod +x Abrir-Mac-Linux.command` en Terminal, o clic derecho → **Abrir**. Si falta Python: `xcode-select --install`. |
| La app no funciona sin conexión | Debe haberse cargado una vez con red y con el service worker activo; recarga una vez si acabas de instalar. |

---

## Limitaciones conocidas

- Los PDFs cifrados con contraseña no se procesan (se muestra un error comprensible).
- La detección vectorial espera el marco negro estándar de Vinted/InPost (400–450 × 260–310 pt); maquetas muy distintas requieren ajuste manual.
- «Sin Reference» asume la divisoria interior en `x = 172,22 pt`; con otra maqueta usa el modo manual.
- El diálogo de impresión nativo depende del navegador y de sus opciones de papel; la app no puede seleccionar impresora ni imprimir en silencio.
- El envío USB está calibrado para TSPL a 203 ppp y 1 bit (800 × 1200 px, `BITMAP` de 100 bytes por fila). Otros modelos o firmwares pueden requerir ajustes.
- En la primera visita sin Internet la app no puede descargar las librerías de PDF.

---

## Descargo de responsabilidad

Proyecto independiente sin ánimo de lucro. **No está afiliado, asociado ni respaldado por Vinted, InPost ni HPRT.** «Vinted», «InPost» y «PL80E» se mencionan únicamente con fines descriptivos e identificativos. Verifica siempre que la etiqueta impresa es legible y cumple los requisitos de tamaño y calidad de tu transportista antes de pegarla en el paquete.
