/* ==========================================================================
 * RecortePL80E · app.js
 * --------------------------------------------------------------------------
 * PWA 100 % client-side para recortar etiquetas de envío de Vinted y dejarlas
 * listas para una impresora térmica PL80E (100 × 150 mm, 203 dpi).
 *
 * Bloques:
 *   1. Constantes y utilidades puras (testeables en Node).
 *   2. Detección vectorial con pdf.js (getOperatorList) + fallback A4 exacto.
 *   3. Recorte vectorial con pdf-lib (setMediaBox + setCropBox + setRotation).
 *   4. Rasterizado 1 bit y comandos TSPL para WebUSB.
 *   5. Interfaz (solo navegador): estado, vista previa, lote, impresión, PWA.
 *
 * En Node (tests) se exportan las funciones puras sin arrancar la UI.
 * ========================================================================== */

(() => {
  'use strict';

  /* ========================================================================
   * 1. CONSTANTES Y UTILIDADES PURAS
   * ====================================================================== */

  const APP_VERSION = '1.1.0';
  const PT_TO_MM = 25.4 / 72;

  const CDN = Object.freeze({
    pdfWorker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js',
    cmaps: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/',
    standardFonts: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/',
  });

  const A4 = Object.freeze({ width: 595.28, height: 841.89, tolerance: 3.0 });

  /** Marco exterior estándar Vinted/InPost dentro de un A4 (pt, origen inferior izquierdo). */
  const FALLBACK_FRAME = Object.freeze({ x: 85.29, y: 36.25, w: 424.70, h: 283.30 });

  /** Línea negra divisoria interior de la columna «Reference» en las etiquetas Vinted A4. */
  const INNER_REFERENCE_X = 172.22;

  /** Margen de seguridad alrededor del marco para no segar el trazo exterior. */
  const CROP_MARGIN = 0.5;

  /** Reglas del marco vectorial (pt). Se admiten etiquetas horizontales y verticales. */
  const FRAME_RULES = Object.freeze({
    longMin: 400,
    longMax: 450,
    shortMin: 260,
    shortMax: 310,
    ratioMin: 1.45,
    ratioMax: 1.55,
    idealLong: FALLBACK_FRAME.w,
    idealShort: FALLBACK_FRAME.h,
  });

  /** Constantes de impresión térmica PL80E / TSPL. */
  const TSPL = Object.freeze({
    WIDTH_MM: 100,
    HEIGHT_MM: 150,
    GAP_MM: 2,
    RASTER_WIDTH: 800,
    RASTER_HEIGHT: 1200,
    BYTES_PER_ROW: 100,
    THRESHOLD: 176,
    CHUNK_SIZE: 8192,
  });

  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

  function normalizeRotation(rotation) {
    const turns = Math.round((Number(rotation) || 0) / 90);
    return (((turns * 90) % 360) + 360) % 360;
  }

  function identityMatrix() {
    return [1, 0, 0, 1, 0, 0];
  }

  /** Multiplica dos matrices PDF [a,b,c,d,e,f]: devuelve m × n. */
  function multiplyMatrices(m, n) {
    return [
      m[0] * n[0] + m[2] * n[1],
      m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3],
      m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4],
      m[1] * n[4] + m[3] * n[5] + m[5],
    ];
  }

  function applyMatrix(matrix, x, y) {
    return {
      x: matrix[0] * x + matrix[2] * y + matrix[4],
      y: matrix[1] * x + matrix[3] * y + matrix[5],
    };
  }

  function normalizeView(view) {
    if (Array.isArray(view) && view.length === 4) {
      return { x: view[0], y: view[1], w: view[2] - view[0], h: view[3] - view[1] };
    }
    if (view && Number.isFinite(view.x) && Number.isFinite(view.y) && Number.isFinite(view.w) && Number.isFinite(view.h)) {
      return { x: view.x, y: view.y, w: view.w, h: view.h };
    }
    if (view && Number.isFinite(view.width) && Number.isFinite(view.height)) {
      return { x: 0, y: 0, w: view.width, h: view.height };
    }
    return { x: 0, y: 0, w: A4.width, h: A4.height };
  }

  /** Dimensiones tal y como se ven aplicando un giro de página múltiplo de 90°. */
  function displayedDims(box, rotation) {
    const rot = normalizeRotation(rotation);
    return rot % 180 === 90 ? { w: box.h, h: box.w } : { w: box.w, h: box.h };
  }

  /** Giro final para que la etiqueta recortada quede vertical en el rollo. */
  function autoRotation(baseRotation, crop) {
    const base = normalizeRotation(baseRotation);
    const dims = displayedDims(crop, base);
    return dims.w > dims.h + 0.01 ? normalizeRotation(base + 270) : base;
  }

  /** Devuelve el recorte en coordenadas absolutas del usuario PDF. */
  function clampCrop(box, view) {
    const page = normalizeView(view);
    const pageRight = page.x + page.w;
    const pageTop = page.y + page.h;
    const minSize = 1;
    const left = clamp(box.x, page.x, pageRight - minSize);
    const bottom = clamp(box.y, page.y, pageTop - minSize);
    const right = clamp(box.x + box.w, left + minSize, pageRight);
    const top = clamp(box.y + box.h, bottom + minSize, pageTop);
    return { x: left, y: bottom, w: right - left, h: top - bottom };
  }

  function expectedInnerX(frame) {
    const f = normalizeView(frame);
    const isLandscape = f.w >= f.h;
    if (isLandscape && INNER_REFERENCE_X > f.x + f.w * 0.08 && INNER_REFERENCE_X < f.x + f.w * 0.6) {
      return INNER_REFERENCE_X;
    }
    return f.x + f.w * ((INNER_REFERENCE_X - FALLBACK_FRAME.x) / FALLBACK_FRAME.w);
  }

  /**
   * Recorte predefinido para un modo. Los modos "full" e "interior" parten del
   * marco detectado; "manual" devuelve el recorte actual del elemento.
   */
  function computeCrop(item, mode = item.baseMode) {
    const view = normalizeView(item.view);
    const det = item.detection;
    if (mode === 'manual') return clampCrop(item.crop, view);
    const frame = det.frame;
    const margin = Number.isFinite(det.margin) ? det.margin : CROP_MARGIN;
    let box;
    if (mode === 'interior') {
      const right = frame.x + frame.w + margin;
      const left = Math.min(det.innerX - margin, right - 12);
      box = { x: left, y: frame.y - margin, w: right - left, h: frame.h + 2 * margin };
    } else {
      box = { x: frame.x - margin, y: frame.y - margin, w: frame.w + 2 * margin, h: frame.h + 2 * margin };
    }
    return clampCrop(box, view);
  }

  function finalRotation(item) {
    if (item.rotationOverride !== null && item.rotationOverride !== undefined) {
      return normalizeRotation(item.rotationOverride);
    }
    return autoRotation(item.baseRotation, item.crop);
  }

  function specFromItem(item) {
    return {
      bytes: item.bytes,
      pageIndex: item.pageIndex,
      crop: { ...item.crop },
      rotation: finalRotation(item),
    };
  }

  /** Tamaño del marco: 400–450 × 260–310 pt y ratio 1,45–1,55 (en cualquier orientación). */
  function evaluateFrameSize(width, height) {
    if (!(width > 0) || !(height > 0)) return { ok: false, orientation: null, score: Infinity };
    const landscape = width >= height;
    const long = landscape ? width : height;
    const short = landscape ? height : width;
    const ratio = long / short;
    const R = FRAME_RULES;
    const ok = long >= R.longMin && long <= R.longMax
      && short >= R.shortMin && short <= R.shortMax
      && ratio >= R.ratioMin && ratio <= R.ratioMax;
    if (!ok) return { ok: false, orientation: null, score: Infinity };
    const score = Math.abs(long - R.idealLong) + Math.abs(short - R.idealShort) + Math.abs(ratio - 1.5) * 90;
    return { ok: true, orientation: landscape ? 'landscape' : 'portrait', score };
  }

  /* ------------------------------------------------------------------------
   * 1.1 Geometría vectorial a partir de la lista de operadores de pdf.js
   * ---------------------------------------------------------------------- */

  function flattenNumbers(values) {
    const out = [];
    const walk = (value) => {
      if (ArrayBuffer.isView(value)) {
        for (let i = 0; i < value.length; i += 1) out.push(Number(value[i]));
      } else if (Array.isArray(value)) {
        value.forEach(walk);
      } else if (typeof value === 'number') {
        out.push(value);
      }
    };
    walk(values);
    return out;
  }

  function isDarkRgb(args) {
    const v = flattenNumbers(args);
    if (v.length < 3) return true;
    let [r, g, b] = v;
    if (Math.max(r, g, b) <= 1 && (r % 1 !== 0 || g % 1 !== 0 || b % 1 !== 0 || (r + g + b) > 0)) {
      r *= 255; g *= 255; b *= 255;
    }
    return (0.299 * r + 0.587 * g + 0.114 * b) < 120;
  }

  function isDarkGray(args) {
    const v = flattenNumbers(args);
    if (!v.length) return true;
    let gray = v[0];
    if (gray > 0 && gray <= 1) gray *= 255;
    return gray < 120;
  }

  function isDarkCmyk(args) {
    const v = flattenNumbers(args);
    if (v.length < 4) return true;
    let [c, m, y, k] = v;
    const max = Math.max(c, m, y, k);
    if (max > 1) { c /= 255; m /= 255; y /= 255; k /= 255; }
    const r = 255 * (1 - Math.min(1, c + k));
    const g = 255 * (1 - Math.min(1, m + k));
    const b = 255 * (1 - Math.min(1, y + k));
    return (0.299 * r + 0.587 * g + 0.114 * b) < 120;
  }

  function cleanPoints(points) {
    const out = [];
    for (const p of points) {
      const last = out[out.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-6) out.push(p);
    }
    return out;
  }

  /**
   * Recorre la OperatorList de pdf.js manteniendo el CTM y los colores.
   * Devuelve bucles cerrados (rectángulos/loops) y segmentos largos, todo en
   * coordenadas de usuario del PDF (origen inferior izquierdo).
   */
  function extractVectorGeometry(operatorList, OPS) {
    const geom = { loops: [], segments: [] };
    if (!operatorList || !OPS) return geom;

    const fnArray = operatorList.fnArray || [];
    const argsArray = operatorList.argsArray || [];
    const has = (key) => Object.prototype.hasOwnProperty.call(OPS, key) && OPS[key] !== undefined;

    let ctm = identityMatrix();
    let fillDark = true;
    let strokeDark = true;
    const ctmStack = [];
    const formStack = [];
    let path = null;

    const emptyPath = () => ({ contours: [], current: null });
    const ensurePath = () => {
      if (!path) path = emptyPath();
      return path;
    };
    const mapPoint = (x, y) => applyMatrix(ctm, x, y);

    const startContour = (x, y) => {
      const p = ensurePath();
      const contour = { points: [mapPoint(x, y)], closed: false };
      p.contours.push(contour);
      p.current = contour;
      return contour;
    };
    const lineTo = (x, y) => {
      const p = ensurePath();
      const pt = mapPoint(x, y);
      if (!p.current) {
        p.current = { points: [pt], closed: false };
        p.contours.push(p.current);
        return;
      }
      p.current.points.push(pt);
    };
    const addRect = (x, y, w, h) => {
      const p = ensurePath();
      const pts = [
        mapPoint(x, y),
        mapPoint(x + w, y),
        mapPoint(x + w, y + h),
        mapPoint(x, y + h),
      ];
      p.contours.push({ points: pts, closed: true });
      p.current = null;
    };
    const addSegment = (a, b) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (dx * dx + dy * dy >= 64) geom.segments.push([a.x, a.y, b.x, b.y]);
    };
    const addLoop = (points) => {
      const pts = cleanPoints(points);
      if (pts.length < 3) return;
      let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity; let area2 = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        area2 += p.x * q.y - q.x * p.y;
      }
      geom.loops.push({
        points: pts,
        box: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
        area: Math.abs(area2) / 2,
      });
    };

    const processPathOps = (pathOps, coords) => {
      if (!pathOps || !coords) return;
      let i = 0;
      for (let k = 0; k < pathOps.length; k += 1) {
        const op = pathOps[k];
        if (op === OPS.moveTo) {
          startContour(coords[i], coords[i + 1]); i += 2;
        } else if (op === OPS.lineTo) {
          lineTo(coords[i], coords[i + 1]); i += 2;
        } else if (op === OPS.curveTo) {
          lineTo(coords[i + 4], coords[i + 5]); i += 6;
        } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
          lineTo(coords[i + 2], coords[i + 3]); i += 4;
        } else if (op === OPS.closePath) {
          if (path && path.current) {
            path.current.closed = true;
            path.current = null;
          }
        } else if (op === OPS.rectangle) {
          addRect(coords[i], coords[i + 1], coords[i + 2], coords[i + 3]); i += 4;
        }
      }
    };

    const finishPath = (paintFill, paintStroke) => {
      if (!path) return;
      const doFill = paintFill && fillDark;
      const doStroke = paintStroke && strokeDark;
      if (doFill || doStroke) {
        for (const contour of path.contours) {
          let pts = cleanPoints(contour.points);
          if (pts.length < 2) continue;
          const first = pts[0];
          const last = pts[pts.length - 1];
          const gap = Math.hypot(first.x - last.x, first.y - last.y);
          const geoClosed = contour.closed || gap <= 0.75;
          if (doFill && pts.length >= 3) {
            const loopPts = gap <= 0.01 ? pts.slice(0, -1) : pts;
            if (loopPts.length >= 3) {
              addLoop(loopPts);
              for (let i = 0; i < loopPts.length; i += 1) addSegment(loopPts[i], loopPts[(i + 1) % loopPts.length]);
            }
          } else if (doStroke && pts.length >= 3 && geoClosed) {
            const loopPts = gap <= 0.01 ? pts.slice(0, -1) : pts;
            if (loopPts.length >= 3) addLoop(loopPts);
          }
          if (doStroke) {
            for (let i = 1; i < pts.length; i += 1) addSegment(pts[i - 1], pts[i]);
            if (geoClosed && gap > 0.01) addSegment(last, first);
          }
        }
      }
      path = null;
    };

    const paintOps = new Map();
    const paint = (name, value) => { if (has(name)) paintOps.set(OPS[name], value); };
    paint('stroke', { fill: false, stroke: true });
    paint('closeStroke', { fill: false, stroke: true });
    paint('fill', { fill: true, stroke: false });
    paint('eoFill', { fill: true, stroke: false });
    paint('fillStroke', { fill: true, stroke: true });
    paint('closeFillStroke', { fill: true, stroke: true });
    paint('eoFillStroke', { fill: true, stroke: true });
    paint('closeEOFillStroke', { fill: true, stroke: true });

    for (let index = 0; index < fnArray.length; index += 1) {
      const fn = fnArray[index];
      const args = argsArray[index];
      if (fn === OPS.save) {
        ctmStack.push({ ctm: ctm.slice(), fillDark, strokeDark });
      } else if (fn === OPS.restore) {
        const saved = ctmStack.pop();
        if (saved) { ctm = saved.ctm; fillDark = saved.fillDark; strokeDark = saved.strokeDark; }
      } else if (fn === OPS.transform) {
        const m = flattenNumbers(args);
        if (m.length >= 6) ctm = multiplyMatrices(ctm, m.slice(0, 6));
      } else if (fn === OPS.paintFormXObjectBegin) {
        formStack.push({ ctm: ctm.slice(), fillDark, strokeDark });
        const matrix = args && args[0];
        if (Array.isArray(matrix) && matrix.length === 6) ctm = multiplyMatrices(ctm, matrix);
      } else if (fn === OPS.paintFormXObjectEnd) {
        const saved = formStack.pop();
        if (saved) { ctm = saved.ctm; fillDark = saved.fillDark; strokeDark = saved.strokeDark; }
      } else if (fn === OPS.constructPath) {
        if (args) processPathOps(args[0], args[1]);
      } else if (fn === OPS.rectangle) {
        const c = flattenNumbers(args);
        if (c.length >= 4) addRect(c[0], c[1], c[2], c[3]);
      } else if (fn === OPS.moveTo) {
        const c = flattenNumbers(args);
        if (c.length >= 2) startContour(c[0], c[1]);
      } else if (fn === OPS.lineTo) {
        const c = flattenNumbers(args);
        if (c.length >= 2) lineTo(c[0], c[1]);
      } else if (fn === OPS.closePath) {
        if (path && path.current) { path.current.closed = true; path.current = null; }
      } else if (fn === OPS.setStrokeRGBColor || fn === OPS.setStrokeColor) {
        strokeDark = isDarkRgb(args);
      } else if (fn === OPS.setFillRGBColor || fn === OPS.setFillColor) {
        fillDark = isDarkRgb(args);
      } else if (fn === OPS.setStrokeGray) {
        strokeDark = isDarkGray(args);
      } else if (fn === OPS.setFillGray) {
        fillDark = isDarkGray(args);
      } else if (fn === OPS.setStrokeCMYKColor) {
        strokeDark = isDarkCmyk(args);
      } else if (fn === OPS.setFillCMYKColor) {
        fillDark = isDarkCmyk(args);
      } else if (fn === OPS.endPath) {
        path = null;
      } else if (paintOps.has(fn)) {
        const p = paintOps.get(fn);
        finishPath(p.fill, p.stroke);
      }
    }

    return geom;
  }

  function findInnerDivider(segments, frame) {
    const f = normalizeView(frame);
    const expected = expectedInnerX(f);
    const frameTop = f.y + f.h;
    const minX = f.x + f.w * 0.08;
    const maxX = f.x + f.w * 0.6;
    let best = null;
    for (const seg of segments) {
      const [x1, y1, x2, y2] = seg;
      const dx = Math.abs(x2 - x1);
      const dy = Math.abs(y2 - y1);
      if (dx > 1.5 || dy < f.h * 0.45) continue;
      const x = (x1 + x2) / 2;
      if (x <= minX || x >= maxX) continue;
      const lo = Math.min(y1, y2);
      const hi = Math.max(y1, y2);
      const overlap = Math.min(hi, frameTop) - Math.max(lo, f.y);
      if (overlap < f.h * 0.55) continue;
      const distance = Math.abs(x - expected);
      if (distance > 45) continue;
      const score = distance + (1 - Math.min(1, overlap / f.h)) * 12;
      if (!best || score < best.score) best = { x, score };
    }
    return best ? best.x : null;
  }

  function isA4View(view) {
    const v = normalizeView(view);
    return Math.abs(v.w - A4.width) <= A4.tolerance && Math.abs(v.h - A4.height) <= A4.tolerance;
  }

  /**
   * Reconstruye rectángulos dibujados como cuatro trazos independientes
   * (dos horizontales y dos verticales) en lugar de un único path cerrado.
   */
  function findRectanglesFromSeparateLines(segments, page) {
    const eps = 2;
    const minLine = FRAME_RULES.shortMin - 5;
    const horizontals = [];
    const verticals = [];
    for (const [x1, y1, x2, y2] of segments || []) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      if (Math.abs(dy) <= 0.75 && Math.abs(dx) >= minLine) {
        horizontals.push({ lo: Math.min(x1, x2), hi: Math.max(x1, x2), y: (y1 + y2) / 2 });
      } else if (Math.abs(dx) <= 0.75 && Math.abs(dy) >= minLine) {
        verticals.push({ x: (x1 + x2) / 2, lo: Math.min(y1, y2), hi: Math.max(y1, y2) });
      }
    }
    if (horizontals.length < 2 || verticals.length < 2) return [];
    const found = [];
    const seen = new Set();
    for (let i = 0; i < horizontals.length; i += 1) {
      for (let j = i + 1; j < horizontals.length; j += 1) {
        const a = horizontals[i];
        const b = horizontals[j];
        if (Math.abs(a.y - b.y) < 50) continue;
        if (Math.abs(a.lo - b.lo) > 1.5 || Math.abs(a.hi - b.hi) > 1.5) continue;
        const x = Math.min(a.lo, b.lo);
        const right = Math.max(a.hi, b.hi);
        const bottom = Math.min(a.y, b.y);
        const top = Math.max(a.y, b.y);
        const w = right - x;
        const h = top - bottom;
        if (!evaluateFrameSize(w, h).ok) continue;
        if (x < page.x - eps || bottom < page.y - eps
          || right > page.x + page.w + eps || top > page.y + page.h + eps) continue;
        const hasLeft = verticals.some((s) => Math.abs(s.x - x) <= 1.5 && s.lo <= bottom + 1.5 && s.hi >= top - 1.5);
        const hasRight = verticals.some((s) => Math.abs(s.x - right) <= 1.5 && s.lo <= bottom + 1.5 && s.hi >= top - 1.5);
        if (!hasLeft || !hasRight) continue;
        const key = `${x.toFixed(1)}:${bottom.toFixed(1)}:${w.toFixed(1)}:${h.toFixed(1)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({ x, y: bottom, w, h });
      }
    }
    return found;
  }

  /**
   * Decide el marco de una página a partir de la geometría vectorial.
   * 1) marco vectorial válido; 2) fallback A4 exacto; 3) página completa.
   */
  function detectFrameFromGeometry(geometry, view) {
    const page = normalizeView(view);
    const eps = 2;
    let best = null;
    const loops = geometry && Array.isArray(geometry.loops) ? geometry.loops : [];
    for (const loop of loops) {
      const box = loop.box;
      if (!box) continue;
      if (box.x < page.x - eps || box.y < page.y - eps
        || box.x + box.w > page.x + page.w + eps || box.y + box.h > page.y + page.h + eps) continue;
      const size = evaluateFrameSize(box.w, box.h);
      if (!size.ok) continue;
      const bboxArea = box.w * box.h;
      const coverage = bboxArea > 0 ? loop.area / bboxArea : 0;
      if (coverage < 0.88) continue;
      if (!best || size.score < best.score) best = { box: { ...box }, size, score: size.score, coverage };
    }

    if (!best) {
      const segments = geometry && Array.isArray(geometry.segments) ? geometry.segments : [];
      for (const box of findRectanglesFromSeparateLines(segments, page)) {
        const size = evaluateFrameSize(box.w, box.h);
        if (!size.ok) continue;
        if (!best || size.score < best.score) best = { box: { ...box }, size, score: size.score, coverage: 1 };
      }
    }

    if (best) {
      const frame = best.box;
      const detectedInner = findInnerDivider((geometry && geometry.segments) || [], frame);
      return {
        method: 'vector',
        frame,
        innerX: Number.isFinite(detectedInner) ? detectedInner : expectedInnerX(frame),
        margin: CROP_MARGIN,
        detail: {
          orientation: best.size.orientation,
          score: best.score,
          coverage: best.coverage,
          loops: loops.length,
          innerDetected: Number.isFinite(detectedInner),
        },
      };
    }

    if (isA4View(page)) {
      return {
        method: 'fallback',
        frame: { ...FALLBACK_FRAME },
        innerX: INNER_REFERENCE_X,
        margin: CROP_MARGIN,
        detail: { reason: 'sin-marco-vectorial', loops: loops.length },
      };
    }

    const innerX = page.x + page.w * ((INNER_REFERENCE_X - FALLBACK_FRAME.x) / FALLBACK_FRAME.w);
    return {
      method: 'none',
      frame: { x: page.x, y: page.y, w: page.w, h: page.h },
      innerX,
      margin: 0,
      detail: { reason: 'pagina-no-a4', loops: loops.length },
    };
  }

  function getPageView(page) {
    if (page && Array.isArray(page.view) && page.view.length === 4) {
      const [x0, y0, x1, y1] = page.view;
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    const vp = page.getViewport({ scale: 1 });
    if (Array.isArray(vp.viewBox) && vp.viewBox.length === 4) {
      const [x0, y0, x1, y1] = vp.viewBox;
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    return { x: 0, y: 0, w: vp.width, h: vp.height };
  }

  /** Detecta el marco de una página pdf.js ya cargada. */
  async function detectPage(page, options = {}) {
    const lib = options.pdfjsLib || globalThis.pdfjsLib;
    if (!lib) throw new Error('pdf.js no está disponible');
    const view = getPageView(page);
    const baseRotation = normalizeRotation(page.rotate || 0);
    const operatorList = await page.getOperatorList();
    const geometry = extractVectorGeometry(operatorList, lib.OPS);
    const detection = detectFrameFromGeometry(geometry, view);
    return { view, baseRotation, detection, geometry };
  }

  /**
   * Analiza un PDF completo y devuelve un elemento por página.
   * `bytes` no se modifica: pdf.js recibe siempre una copia.
   */
  async function analyzePdf(bytes, meta = {}, options = {}) {
    const lib = options.pdfjsLib || globalThis.pdfjsLib;
    if (!lib) throw new Error('pdf.js no está disponible');
    const fileName = meta.fileName || 'etiqueta.pdf';
    const fileId = Number.isFinite(meta.fileId) ? meta.fileId : 1;
    const startId = Number.isFinite(options.startId) ? options.startId : 1;
    const documentOptions = { ...(options.documentOptions || {}), data: bytes.slice() };
    const loadingTask = lib.getDocument(documentOptions);
    let doc;
    try {
      doc = await loadingTask.promise;
      const pageCount = doc.numPages;
      const items = [];
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
        const page = await doc.getPage(pageNumber);
        const info = await detectPage(page, { pdfjsLib: lib });
        const item = {
          id: startId + items.length,
          fileId,
          fileName,
          pageIndex: pageNumber - 1,
          pageCount,
          bytes,
          view: info.view,
          baseRotation: info.baseRotation,
          detection: info.detection,
          crop: null,
          baseMode: 'full',
          rotationOverride: null,
        };
        item.crop = computeCrop(item, 'full');
        items.push(item);
        if (typeof page.cleanup === 'function') {
          try { page.cleanup(); } catch { /* noop */ }
        }
      }
      return items;
    } finally {
      try { await loadingTask.destroy(); } catch { /* noop */ }
    }
  }

  /* ========================================================================
   * 2. RECORTE VECTORIAL CON pdf-lib
   * ====================================================================== */

  function getPdfLib(impl) {
    const lib = impl || globalThis.PDFLib;
    if (!lib || !lib.PDFDocument) throw new Error('pdf-lib no está disponible');
    return lib;
  }

  /**
   * Construye un PDF nuevo con una página por especificación. Cada página hija
   * conserva el contenido vectorial original y recibe MediaBox, CropBox,
   * BleedBox, TrimBox, ArtBox y Rotation del recorte.
   */
  async function buildPdfFromSpecs(specs, pdfLibImpl) {
    if (!Array.isArray(specs) || !specs.length) throw new Error('No hay etiquetas que exportar.');
    const lib = getPdfLib(pdfLibImpl);
    const { PDFDocument, degrees } = lib;
    const out = await PDFDocument.create();
    const sources = new Map();

    for (const spec of specs) {
      let source = sources.get(spec.bytes);
      if (!source) {
        source = await PDFDocument.load(spec.bytes);
        sources.set(spec.bytes, source);
      }
      const [copied] = await out.copyPages(source, [spec.pageIndex]);
      const c = spec.crop;
      const rot = normalizeRotation(spec.rotation);
      copied.setMediaBox(c.x, c.y, c.w, c.h);
      copied.setCropBox(c.x, c.y, c.w, c.h);
      copied.setBleedBox(c.x, c.y, c.w, c.h);
      copied.setTrimBox(c.x, c.y, c.w, c.h);
      if (typeof copied.setArtBox === 'function') copied.setArtBox(c.x, c.y, c.w, c.h);
      copied.setRotation(degrees(rot));
      out.addPage(copied);
    }

    out.setTitle('Etiquetas Vinted recortadas · PL80E');
    out.setSubject('Etiquetas 100 × 150 mm para impresora térmica PL80E');
    out.setCreator('RecortePL80E');
    out.setProducer('RecortePL80E · pdf-lib');
    out.setLanguage('es-ES');
    return out.save({ useObjectStreams: false });
  }

  async function buildCroppedPdf(item, pdfLibImpl) {
    return buildPdfFromSpecs([specFromItem(item)], pdfLibImpl);
  }

  async function buildCombinedPdf(items, pdfLibImpl) {
    if (!Array.isArray(items) || !items.length) throw new Error('No hay etiquetas que exportar.');
    return buildPdfFromSpecs(items.map(specFromItem), pdfLibImpl);
  }

  /* ========================================================================
   * 3. NOMBRES, ZIP, RASTERIZADO 1 BIT Y TSPL
   * ====================================================================== */

  function sanitizeFileBase(name) {
    let base = String(name || 'etiqueta.pdf');
    base = base.replace(/\.pdf$/i, '');
    base = base.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_');
    base = base.replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '');
    if (!base) base = 'etiqueta';
    if (base.length > 70) base = base.slice(0, 70).replace(/[.\s]+$/g, '');
    return base || 'etiqueta';
  }

  function outputPdfName(item) {
    return `${sanitizeFileBase(item.fileName)}_PL80E.pdf`;
  }

  function zipEntryName(item, index = 0) {
    const pageSuffix = item.pageCount > 1 ? `_p${item.pageIndex + 1}` : '';
    return `${String(index + 1).padStart(2, '0')}_${sanitizeFileBase(item.fileName)}${pageSuffix}_PL80E.pdf`;
  }

  const ZIP_COMBINED_NAME = '00_todas_las_etiquetas_PL80E.pdf';
  const ZIP_FILE_NAME = 'etiquetas_PL80E.zip';

  /**
   * Genera un ZIP (STORE, sin compresión para no perder tiempo ni memoria) con
   * un PDF por etiqueta más el lote combinado. En navegador devuelve Blob; en
   * Node se puede pedir options.type = 'nodebuffer'.
   */
  async function buildZipArchive(items, options = {}) {
    if (!Array.isArray(items) || !items.length) throw new Error('No hay etiquetas que exportar.');
    const JSZipImpl = options.jszip || globalThis.JSZip;
    if (!JSZipImpl) throw new Error('JSZip no está disponible');
    const zip = new JSZipImpl();
    const combined = await buildPdfFromSpecs(items.map(specFromItem), options.pdfLib);
    zip.file(ZIP_COMBINED_NAME, combined);
    for (let i = 0; i < items.length; i += 1) {
      const pdf = await buildCroppedPdf(items[i], options.pdfLib);
      zip.file(zipEntryName(items[i], i), pdf);
    }
    const type = options.type || 'blob';
    const generateOptions = { type, compression: 'STORE', platform: 'DOS' };
    if (type === 'blob') generateOptions.mimeType = 'application/zip';
    return zip.generateAsync(generateOptions);
  }

  /**
   * Empaqueta píxeles (RGBA o escala de grises) en un bitmap TSPL de 1 bit,
   * MSB primero, 1 = negro, filas de `width / 8` bytes. El umbral es nítido:
   * gris < threshold → negro; gris >= threshold → blanco.
   */
  function packBitmap1Bit(pixels, width = TSPL.RASTER_WIDTH, height = TSPL.RASTER_HEIGHT, threshold = TSPL.THRESHOLD) {
    const count = width * height;
    const grayMode = pixels && pixels.length === count;
    if (!pixels || (!grayMode && pixels.length < count * 4)) {
      throw new Error('El búfer de píxeles no tiene el tamaño esperado.');
    }
    const rowBytes = Math.ceil(width / 8);
    const out = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y += 1) {
      const dstRow = y * rowBytes;
      const srcRow = y * width * (grayMode ? 1 : 4);
      for (let x = 0; x < width; x += 1) {
        let gray;
        if (grayMode) {
          gray = pixels[srcRow + x];
        } else {
          const i = srcRow + x * 4;
          const r = pixels[i];
          const g = pixels[i + 1];
          const b = pixels[i + 2];
          const a = pixels[i + 3];
          // Pesos enteros / 1000 para que un gris puro (r = g = b) sea exacto en el umbral.
          const lum = (299 * r + 587 * g + 114 * b) / 1000;
          gray = a >= 255 ? lum : (lum * a + 255 * (255 - a)) / 255;
        }
        if (gray < threshold) out[dstRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    return out;
  }

  function tsplHeaderText(bytesPerRow = TSPL.BYTES_PER_ROW, height = TSPL.RASTER_HEIGHT) {
    return `SIZE ${TSPL.WIDTH_MM} mm, ${TSPL.HEIGHT_MM} mm\r\n`
      + `GAP ${TSPL.GAP_MM} mm, 0\r\n`
      + 'CLS\r\n'
      + `BITMAP 0,0,${bytesPerRow},${height},0,`;
  }

  const TSPL_FOOTER_TEXT = '\r\nPRINT 1\r\n';

  /** Trocea el trabajo TSPL en cabecera ASCII + bitmap binario + pie ASCII. */
  function buildTsplParts(bitmap, encoderImpl) {
    const Encoder = encoderImpl || globalThis.TextEncoder;
    if (!Encoder) throw new Error('TextEncoder no está disponible');
    const data = bitmap instanceof Uint8Array ? bitmap : new Uint8Array(bitmap);
    if (data.length !== TSPL.BYTES_PER_ROW * TSPL.RASTER_HEIGHT) {
      throw new Error('El bitmap TSPL debe ocupar 100 × 1200 bytes.');
    }
    const encoder = new Encoder();
    return {
      header: encoder.encode(tsplHeaderText(TSPL.BYTES_PER_ROW, TSPL.RASTER_HEIGHT)),
      data,
      footer: encoder.encode(TSPL_FOOTER_TEXT),
    };
  }

  function tsplJobBytes(parts) {
    return parts.header.length + parts.data.length + parts.footer.length;
  }

  /* ------------------------------------------------------------------------
   * Formato para la interfaz
   * ---------------------------------------------------------------------- */

  function formatNumber(value, digits = 2) {
    const n = Number.isFinite(value) ? value : 0;
    try {
      return n.toLocaleString('es-ES', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
        useGrouping: false,
      });
    } catch {
      return n.toFixed(digits).replace('.', ',');
    }
  }

  const formatPt = (value) => formatNumber(value, 2);

  function formatMm(pt, digits = 1) {
    return formatNumber(pt * PT_TO_MM, digits);
  }

  function methodLabel(method) {
    if (method === 'vector') return 'Marco vectorial';
    if (method === 'fallback') return 'Marco A4';
    return 'Página completa';
  }

  /* ========================================================================
   * 4. INTERFAZ (solo navegador)
   * ====================================================================== */

  const el = {};

  const state = {
    items: [],
    activeId: null,
    view: 'original',
    nextId: 1,
    nextFileId: 1,
    busy: false,
    libsReady: false,
    previewToken: 0,
    previewTimer: 0,
    previewQueue: Promise.resolve(),
    dragDepth: 0,
    installPrompt: null,
    usb: {
      supported: false,
      device: null,
      endpointNumber: null,
      interfaceNumber: null,
      connected: false,
      busy: false,
    },
    sw: { registration: null, hadController: false, reloading: false },
  };

  const reduceMotion = () => {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
  };

  function getActiveItem() {
    return state.items.find((item) => item.id === state.activeId) || null;
  }

  function cacheElements() {
    const ids = [
      'hero', 'workspace', 'dropzone', 'file-input', 'add-files-btn', 'batch-list', 'batch-count',
      'tab-original', 'tab-final', 'preview-title', 'preview-file', 'preview-stage', 'original-stack',
      'original-canvas', 'overlay-canvas', 'final-stack', 'final-canvas', 'preview-loader',
      'preview-legend', 'preview-dims', 'reset-btn', 'mode-full-sub', 'mode-interior-sub',
      'detect-note', 'detect-title', 'detect-detail', 'range-x', 'range-y', 'range-w', 'range-h',
      'val-x', 'val-y', 'val-w', 'val-h', 'rotate-btn', 'auto-rotation-btn', 'rotation-title',
      'rotation-detail', 'print-btn', 'print-btn-label', 'print-hint', 'print-count', 'usb-btn',
      'usb-panel', 'usb-dot', 'usb-status-text', 'usb-progress', 'usb-progress-bar',
      'usb-disconnect-btn', 'usb-fineprint', 'download-btn', 'download-btn-label', 'download-btn-sub',
      'net-pill', 'net-text', 'install-btn', 'help-btn', 'drop-overlay', 'busy-bar', 'busy-text',
      'toast-region', 'print-frame', 'help-dialog', 'help-close', 'help-done', 'fatal-banner',
      'fatal-retry', 'app-version',
    ];
    for (const id of ids) {
      el[id.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = document.getElementById(id);
    }
    el.modeInputs = Array.from(document.querySelectorAll('input[name="crop-mode"]'));
    el.ranges = { x: el.rangeX, y: el.rangeY, w: el.rangeW, h: el.rangeH };
    el.outputs = { x: el.valX, y: el.valY, w: el.valW, h: el.valH };
  }

  function showToast(message, type = 'info', options = {}) {
    if (!el.toastRegion) return null;
    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('class', 'toast-icon');
    icon.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    const iconId = type === 'success' ? '#i-check' : type === 'error' ? '#i-info' : type === 'info' ? '#i-info' : '#i-info';
    use.setAttribute('href', iconId);
    icon.appendChild(use);
    toast.appendChild(icon);

    const text = document.createElement('span');
    text.className = 'toast-message';
    text.textContent = message;
    toast.appendChild(text);

    let timer = 0;
    const dismiss = () => {
      if (!toast.isConnected || toast.classList.contains('is-leaving')) return;
      window.clearTimeout(timer);
      toast.classList.add('is-leaving');
      window.setTimeout(() => toast.remove(), 220);
    };

    if (options.actionLabel && typeof options.onAction === 'function') {
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'toast-action';
      action.textContent = options.actionLabel;
      action.addEventListener('click', () => {
        try { options.onAction(); } finally { dismiss(); }
      });
      toast.appendChild(action);
    }

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', 'Cerrar aviso');
    close.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-x"></use></svg>';
    close.addEventListener('click', dismiss);
    toast.appendChild(close);

    while (el.toastRegion.children.length >= 4) el.toastRegion.firstElementChild.remove();
    el.toastRegion.appendChild(toast);

    const duration = Number.isFinite(options.duration)
      ? options.duration
      : (type === 'error' ? 8000 : type === 'success' ? 4500 : 5200);
    timer = window.setTimeout(dismiss, duration);
    toast.addEventListener('mouseenter', () => window.clearTimeout(timer));
    toast.addEventListener('mouseleave', () => { timer = window.setTimeout(dismiss, 2400); });
    return toast;
  }

  function setBusy(text) {
    state.busy = text !== null && text !== undefined && text !== '';
    if (el.busyBar) el.busyBar.hidden = !state.busy;
    if (state.busy && el.busyText) el.busyText.textContent = text;
    syncActionButtons();
  }

  function setBusyText(text) {
    if (state.busy && el.busyText) el.busyText.textContent = text;
  }

  function showWorkspace(show) {
    el.hero.hidden = show;
    el.workspace.hidden = !show;
  }

  function syncActionButtons() {
    const item = getActiveItem();
    const locked = state.busy || !item;
    const buttons = [el.printBtn, el.usbBtn, el.downloadBtn, el.resetBtn, el.rotateBtn, el.autoRotationBtn];
    for (const button of buttons) {
      if (button) button.disabled = locked;
    }
    for (const input of el.modeInputs || []) input.disabled = locked;
    for (const range of Object.values(el.ranges || {})) if (range) range.disabled = locked;
    if (el.addFilesBtn) el.addFilesBtn.disabled = state.busy;
    if (el.batchList) {
      for (const button of el.batchList.querySelectorAll('button')) button.disabled = state.busy;
    }
  }

  /* ------------------------------------------------------------------------
   * 4.1 Lote
   * ---------------------------------------------------------------------- */

  function rebuildBatch() {
    if (!el.batchList) return;
    el.batchList.textContent = '';
    state.items.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'batch-item';
      row.setAttribute('role', 'listitem');
      if (item.id === state.activeId) row.classList.add('is-selected');

      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'batch-select';
      const labelName = `${item.fileName}${item.pageCount > 1 ? `, página ${item.pageIndex + 1} de ${item.pageCount}` : ''}`;
      select.setAttribute('aria-label', `Seleccionar etiqueta ${index + 1}: ${labelName}`);
      select.setAttribute('aria-current', item.id === state.activeId ? 'true' : 'false');

      const num = document.createElement('span');
      num.className = 'batch-num';
      num.textContent = String(index + 1).padStart(2, '0');

      const info = document.createElement('span');
      info.className = 'batch-info';
      const name = document.createElement('span');
      name.className = 'batch-name';
      name.textContent = `${item.fileName}${item.pageCount > 1 ? ` · p. ${item.pageIndex + 1}` : ''}`;
      name.title = labelName;
      const meta = document.createElement('span');
      meta.className = 'batch-meta';
      const dot = document.createElement('span');
      dot.className = 'batch-dot';
      dot.dataset.kind = item.detection.method;
      const metaText = document.createElement('span');
      metaText.textContent = `${methodLabel(item.detection.method)}${item.pageCount > 1 ? ` · pág. ${item.pageIndex + 1}/${item.pageCount}` : ''}`;
      meta.append(dot, metaText);
      info.append(name, meta);
      select.append(num, info);
      select.addEventListener('click', () => selectItem(item.id));

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'batch-remove';
      remove.setAttribute('aria-label', `Quitar etiqueta ${index + 1} del lote: ${labelName}`);
      remove.title = 'Quitar del lote';
      remove.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-x"></use></svg>';
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        removeItem(item.id);
      });

      row.append(select, remove);
      el.batchList.appendChild(row);
    });
    el.batchCount.textContent = String(state.items.length);
    syncActionButtons();
  }

  function selectItem(id) {
    if (state.busy || id === state.activeId) return;
    if (!state.items.some((item) => item.id === id)) return;
    state.activeId = id;
    rebuildBatch();
    syncUI();
    invalidatePreview(0);
  }

  function removeItem(id) {
    if (state.busy) return;
    const index = state.items.findIndex((item) => item.id === id);
    if (index < 0) return;
    const [removed] = state.items.splice(index, 1);
    if (state.activeId === id) {
      const next = state.items[index] || state.items[index - 1] || null;
      state.activeId = next ? next.id : null;
    }
    if (!state.items.length) {
      state.activeId = null;
      state.previewToken += 1;
      window.clearTimeout(state.previewTimer);
      if (el.previewLoader) el.previewLoader.hidden = true;
      clearPreviewCanvases();
      showWorkspace(false);
      rebuildBatch();
      syncActionButtons();
      window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });
    } else {
      rebuildBatch();
      syncUI();
      invalidatePreview(0);
    }
    showToast(`«${removed.fileName}»${removed.pageCount > 1 ? ` (pág. ${removed.pageIndex + 1})` : ''} se ha quitado del lote.`, 'info', { duration: 3200 });
  }

  function clearPreviewCanvases() {
    for (const canvas of [el.originalCanvas, el.overlayCanvas, el.finalCanvas]) {
      if (!canvas) continue;
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  /* ------------------------------------------------------------------------
   * 4.2 Sincronización de controles y textos
   * ---------------------------------------------------------------------- */

  function setRange(input, value, min, max) {
    const lo = Math.min(min, max - 0.01);
    const hi = Math.max(max, lo + 0.01);
    input.min = String(lo);
    input.max = String(hi);
    input.step = '0.01';
    const safe = clamp(value, lo, hi);
    input.value = String(safe);
    const fill = hi > lo ? ((safe - lo) / (hi - lo)) * 100 : 0;
    input.style.setProperty('--fill', `${clamp(fill, 0, 100)}%`);
  }

  function describeDetection(item) {
    const det = item.detection;
    const f = det.frame;
    if (det.method === 'vector') {
      return {
        title: 'Marco vectorial detectado',
        detail: `Rectángulo de ${formatPt(f.w)} × ${formatPt(f.h)} pt (${formatMm(f.w)} × ${formatMm(f.h)} mm) con ${formatNumber(det.margin, 1)} pt de margen de seguridad.`,
      };
    }
    if (det.method === 'fallback') {
      return {
        title: 'Marco A4 de Vinted / InPost',
        detail: 'El PDF no tiene un marco vectorial válido (probablemente es una imagen). Aplicamos el marco A4 exacto con 0,5 pt de margen.',
      };
    }
    return {
      title: 'Sin marco detectable',
      detail: `La página no es A4 (${formatMm(item.view.w)} × ${formatMm(item.view.h)} mm) y no contiene un marco vectorial. Se recorta la página completa; ajusta con los sliders.`,
    };
  }

  function updatePreviewMeta() {
    const item = getActiveItem();
    if (!item || !el.previewDims) return;
    if (state.view === 'final') {
      const rot = finalRotation(item);
      const dims = displayedDims(item.crop, rot);
      el.previewDims.textContent = `Final ${formatMm(dims.w)} × ${formatMm(dims.h)} mm · ${formatPt(dims.w)} × ${formatPt(dims.h)} pt · giro ${rot}°`;
    } else {
      const baseDims = displayedDims(item.view, item.baseRotation);
      const cropShown = displayedDims(item.crop, item.baseRotation);
      el.previewDims.textContent = `Original ${formatMm(baseDims.w)} × ${formatMm(baseDims.h)} mm · recorte ${formatPt(cropShown.w)} × ${formatPt(cropShown.h)} pt`;
    }
  }

  function syncUI() {
    const item = getActiveItem();
    if (!item) {
      syncActionButtons();
      return;
    }
    const det = item.detection;
    const view = item.view;
    const isA4 = Math.abs(view.w - A4.width) <= A4.tolerance && Math.abs(view.h - A4.height) <= A4.tolerance;

    // Cabecera de la vista previa
    el.previewTitle.textContent = state.view === 'final'
      ? 'Etiqueta final · PL80E'
      : (isA4 ? 'A4 original' : 'Página original');
    el.previewFile.textContent = `${item.fileName}${item.pageCount > 1 ? ` · página ${item.pageIndex + 1} de ${item.pageCount}` : ''}`;
    el.previewFile.title = item.fileName;

    // Modos
    for (const input of el.modeInputs) input.checked = input.value === item.baseMode;
    const fullCrop = computeCrop(item, 'full');
    const fullDims = displayedDims(fullCrop, autoRotation(item.baseRotation, fullCrop));
    el.modeFullSub.textContent = `${formatMm(fullDims.w)} × ${formatMm(fullDims.h)} mm`;
    const interiorCrop = computeCrop(item, 'interior');
    const interiorDims = displayedDims(interiorCrop, autoRotation(item.baseRotation, interiorCrop));
    el.modeInteriorSub.textContent = `${formatMm(interiorDims.w)} × ${formatMm(interiorDims.h)} mm`;

    // Nota de detección
    const note = describeDetection(item);
    el.detectNote.dataset.kind = det.method;
    el.detectTitle.textContent = note.title;
    el.detectDetail.textContent = note.detail;

    // Sliders (coordenadas de usuario del PDF: origen inferior izquierdo)
    const right = view.x + view.w;
    const top = view.y + view.h;
    const crop = item.crop;
    setRange(el.rangeX, crop.x, view.x, right - crop.w);
    setRange(el.rangeY, crop.y, view.y, top - crop.h);
    setRange(el.rangeW, crop.w, 12, right - crop.x);
    setRange(el.rangeH, crop.h, 12, top - crop.y);
    el.outputs.x.textContent = formatPt(crop.x);
    el.outputs.y.textContent = formatPt(crop.y);
    el.outputs.w.textContent = formatPt(crop.w);
    el.outputs.h.textContent = formatPt(crop.h);

    // Giro
    const rot = finalRotation(item);
    const manualRotation = item.rotationOverride !== null && item.rotationOverride !== undefined;
    if (manualRotation) {
      el.rotationTitle.textContent = `Giro manual · ${rot}°`;
      el.rotationDetail.textContent = `La etiqueta se imprimirá con giro ${rot}°. Pulsa «Volver a auto» para que la app vuelva a decidir.`;
    } else {
      el.rotationTitle.textContent = `Giro automático · ${rot}°`;
      el.rotationDetail.textContent = 'La app gira la etiqueta para que quede vertical en el rollo de 100 × 150 mm.';
    }
    el.autoRotationBtn.hidden = !manualRotation;

    // Salida
    const count = state.items.length;
    const multi = count > 1;
    el.printCount.hidden = !multi;
    el.printCount.textContent = String(count);
    el.printBtnLabel.textContent = multi ? 'Imprimir lote en PL80E' : 'Imprimir en PL80E';
    el.printHint.textContent = multi
      ? `Se abrirá el diálogo con las ${count} etiquetas en un solo PDF (una por página, 100 × 150 mm).`
      : 'Se abrirá el diálogo de impresión con el papel ajustado a 100 × 150 mm.';
    el.downloadBtnLabel.textContent = multi ? 'Descargar ZIP' : 'Descargar PDF';
    el.downloadBtnSub.textContent = multi ? `${count} PDFs + lote combinado` : 'Recorte individual';

    el.previewLegend.hidden = state.view === 'final';
    updatePreviewMeta();
    syncActionButtons();
  }

  /* ------------------------------------------------------------------------
   * 4.3 Eventos de ajuste
   * ---------------------------------------------------------------------- */

  function onModeChange(event) {
    const item = getActiveItem();
    if (!item || state.busy) return;
    const value = event.target.value;
    if (value === item.baseMode) return;
    if (value === 'manual') {
      item.baseMode = 'manual';
      item.crop = clampCrop(item.crop, item.view);
    } else {
      item.baseMode = value;
      item.crop = computeCrop(item, value);
    }
    syncUI();
    invalidatePreview(0);
  }

  function onSliderInput(event) {
    const item = getActiveItem();
    if (!item || state.busy) return;
    const field = event.target.dataset.field;
    const value = Number.parseFloat(event.target.value);
    if (!field || !Number.isFinite(value)) return;
    const view = item.view;
    const right = view.x + view.w;
    const top = view.y + view.h;
    const c = { ...item.crop };
    if (field === 'x') c.x = clamp(value, view.x, right - c.w);
    else if (field === 'y') c.y = clamp(value, view.y, top - c.h);
    else if (field === 'w') c.w = clamp(value, 12, right - c.x);
    else if (field === 'h') c.h = clamp(value, 12, top - c.y);
    item.crop = clampCrop(c, view);
    item.baseMode = 'manual';
    syncUI();
    invalidatePreview(state.view === 'final' ? 120 : 0);
  }

  function onReset() {
    const item = getActiveItem();
    if (!item || state.busy) return;
    item.baseMode = 'full';
    item.crop = computeCrop(item, 'full');
    item.rotationOverride = null;
    syncUI();
    invalidatePreview(0);
    showToast('Recorte y orientación restablecidos.', 'info', { duration: 2800 });
  }

  function onRotate() {
    const item = getActiveItem();
    if (!item || state.busy) return;
    item.rotationOverride = normalizeRotation(finalRotation(item) + 90);
    syncUI();
    invalidatePreview(0);
  }

  function onAutoRotation() {
    const item = getActiveItem();
    if (!item || state.busy || item.rotationOverride === null) return;
    item.rotationOverride = null;
    syncUI();
    invalidatePreview(0);
  }

  function setView(view) {
    if (view !== 'original' && view !== 'final') return;
    if (state.view === view || state.busy) return;
    state.view = view;
    el.tabOriginal.setAttribute('aria-selected', view === 'original' ? 'true' : 'false');
    el.tabFinal.setAttribute('aria-selected', view === 'final' ? 'true' : 'false');
    el.tabOriginal.tabIndex = view === 'original' ? 0 : -1;
    el.tabFinal.tabIndex = view === 'final' ? 0 : -1;
    el.originalStack.hidden = view !== 'original';
    el.finalStack.hidden = view !== 'final';
    const item = getActiveItem();
    if (item) {
      el.previewTitle.textContent = view === 'final'
        ? 'Etiqueta final · PL80E'
        : ((Math.abs(item.view.w - A4.width) <= A4.tolerance && Math.abs(item.view.h - A4.height) <= A4.tolerance) ? 'A4 original' : 'Página original');
    }
    el.previewLegend.hidden = view === 'final';
    updatePreviewMeta();
    invalidatePreview(0);
  }

  /* ------------------------------------------------------------------------
   * 4.4 Motor de vista previa
   * ---------------------------------------------------------------------- */

  function getDocumentOptions() {
    return {
      cMapUrl: CDN.cmaps,
      cMapPacked: true,
      standardFontDataUrl: CDN.standardFonts,
    };
  }

  function beginPdfDocument(bytes, pdfjsImpl) {
    const lib = pdfjsImpl || globalThis.pdfjsLib;
    if (!lib) throw new Error('pdf.js no está disponible');
    return lib.getDocument({ ...getDocumentOptions(), data: bytes.slice() });
  }

  function friendlyError(error) {
    const name = error && error.name ? error.name : '';
    const message = error && error.message ? String(error.message) : String(error || 'Error desconocido');
    if (name === 'PasswordException') return 'el PDF está protegido con contraseña';
    if (name === 'InvalidPDFException' || name === 'FormatError') return 'el archivo no es un PDF válido o está dañado';
    if (name === 'MissingPDFException') return 'no se encontró el PDF';
    if (name === 'RenderingCancelledException') return 'render cancelado';
    return message;
  }

  function previewKeys(item) {
    const dpr = Math.min(Math.round((window.devicePixelRatio || 1) * 10) / 10, 2);
    return {
      orig: `${item.id}:${dpr}`,
      final: `${item.id}:${dpr}:${finalRotation(item)}:${item.crop.x.toFixed(3)}:${item.crop.y.toFixed(3)}:${item.crop.w.toFixed(3)}:${item.crop.h.toFixed(3)}`,
    };
  }

  function showPreviewLoader(show) {
    if (el.previewLoader) el.previewLoader.hidden = !show;
  }

  function invalidatePreview(delay = 0) {
    window.clearTimeout(state.previewTimer);
    state.previewTimer = 0;
    if (delay > 0) {
      state.previewTimer = window.setTimeout(() => {
        state.previewTimer = 0;
        requestPreview();
      }, delay);
    } else {
      requestPreview();
    }
  }

  function requestPreview() {
    const item = getActiveItem();
    if (!item) return;
    const token = ++state.previewToken;
    const keys = previewKeys(item);

    if (state.view === 'original') {
      if (item._origKey === keys.orig) {
        showPreviewLoader(false);
        drawOverlay(item);
        return;
      }
      showPreviewLoader(true);
      state.previewQueue = state.previewQueue.catch(() => {}).then(() => renderOriginalPreview(item, token, keys.orig));
    } else {
      if (item._finalKey === keys.final) {
        showPreviewLoader(false);
        return;
      }
      showPreviewLoader(true);
      state.previewQueue = state.previewQueue.catch(() => {}).then(() => renderFinalPreview(item, token, keys.final));
    }
  }

  async function renderOriginalPreview(item, token, key) {
    if (token !== state.previewToken) return;
    const task = beginPdfDocument(item.bytes);
    try {
      const doc = await task.promise;
      if (token !== state.previewToken) return;
      const page = await doc.getPage(item.pageIndex + 1);
      if (token !== state.previewToken) return;

      const baseVp = page.getViewport({ scale: 1 });
      const maxDim = Math.max(baseVp.width, baseVp.height, 1);
      const scale = clamp(1500 / maxDim, 0.5, 2.2);
      const vp = page.getViewport({ scale });
      const width = Math.max(1, Math.round(vp.width));
      const height = Math.max(1, Math.round(vp.height));

      const canvas = el.originalCanvas;
      canvas.width = width;
      canvas.height = height;
      el.overlayCanvas.width = width;
      el.overlayCanvas.height = height;
      el.originalStack.style.setProperty('--preview-aspect', String(baseVp.width / baseVp.height));

      const ctx = canvas.getContext('2d');
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
      await page.render({ canvasContext: ctx, viewport: vp, background: '#ffffff' }).promise;
      if (token !== state.previewToken) return;

      item._origTransform = Array.from(vp.transform);
      item._origKey = key;
      drawOverlay(item);
      if (token === state.previewToken) showPreviewLoader(false);
    } catch (error) {
      if (token === state.previewToken) {
        showPreviewLoader(false);
        showToast(`No se pudo dibujar la vista previa: ${friendlyError(error)}.`, 'error');
      }
    } finally {
      try { await task.destroy(); } catch { /* noop */ }
    }
  }

  async function renderFinalPreview(item, token, key) {
    if (token !== state.previewToken) return;
    let pdfBytes;
    try {
      pdfBytes = await buildCroppedPdf(item);
    } catch (error) {
      if (token === state.previewToken) {
        showPreviewLoader(false);
        showToast(`No se pudo preparar la vista final: ${friendlyError(error)}.`, 'error');
      }
      return;
    }
    if (token !== state.previewToken) return;

    const task = beginPdfDocument(pdfBytes);
    try {
      const doc = await task.promise;
      if (token !== state.previewToken) return;
      const page = await doc.getPage(1);
      if (token !== state.previewToken) return;

      const baseVp = page.getViewport({ scale: 1 });
      const maxDim = Math.max(baseVp.width, baseVp.height, 1);
      const scale = clamp(1500 / maxDim, 0.5, 3.2);
      const vp = page.getViewport({ scale });
      const width = Math.max(1, Math.round(vp.width));
      const height = Math.max(1, Math.round(vp.height));

      const canvas = el.finalCanvas;
      canvas.width = width;
      canvas.height = height;
      el.finalStack.style.setProperty('--preview-aspect', String(baseVp.width / baseVp.height));

      const ctx = canvas.getContext('2d');
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
      await page.render({ canvasContext: ctx, viewport: vp, background: '#ffffff' }).promise;
      if (token !== state.previewToken) return;

      item._finalKey = key;
      if (token === state.previewToken) showPreviewLoader(false);
    } catch (error) {
      if (token === state.previewToken) {
        showPreviewLoader(false);
        showToast(`No se pudo dibujar la etiqueta final: ${friendlyError(error)}.`, 'error');
      }
    } finally {
      try { await task.destroy(); } catch { /* noop */ }
    }
  }

  function drawOverlay(item) {
    const overlay = el.overlayCanvas;
    if (!overlay || !overlay.width || !overlay.height || !item || !item._origTransform) return;
    const width = overlay.width;
    const height = overlay.height;
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, width, height);

    const tf = item._origTransform;
    const map = (x, y) => applyMatrix(tf, x, y);
    const view = item.view;
    const crop = item.crop;
    const frame = item.detection.frame;
    const topLeft = map(crop.x, crop.y + crop.h);
    const pagePts = [
      map(view.x, view.y), map(view.x + view.w, view.y),
      map(view.x + view.w, view.y + view.h), map(view.x, view.y + view.h),
    ];
    const cropPts = [
      map(crop.x, crop.y), map(crop.x + crop.w, crop.y),
      map(crop.x + crop.w, crop.y + crop.h), map(crop.x, crop.y + crop.h),
    ];
    const trace = (pts) => {
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
    };
    const lineScale = Math.max(1, Math.min(width, height) / 760);

    // Oscurece el A4 fuera del recorte (regla even-odd).
    ctx.save();
    ctx.beginPath();
    trace(pagePts);
    trace(cropPts);
    ctx.fillStyle = 'rgba(3, 9, 13, 0.62)';
    ctx.fill('evenodd');
    ctx.restore();

    // Línea divisoria interior de «Reference» (azul discontinua).
    const innerX = item.detection.innerX;
    if (Number.isFinite(innerX) && innerX > view.x + 0.5 && innerX < view.x + view.w - 0.5) {
      const a = map(innerX, frame.y);
      const b = map(innerX, frame.y + frame.h);
      const dash = Math.max(5, width / 105);
      ctx.save();
      ctx.lineCap = 'butt';
      ctx.setLineDash([dash, dash * 0.72]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = 'rgba(4, 12, 18, 0.72)';
      ctx.lineWidth = 3.2 * lineScale;
      ctx.stroke();
      ctx.strokeStyle = '#72a9ff';
      ctx.lineWidth = 1.55 * lineScale;
      ctx.stroke();
      ctx.restore();
    }

    // Relleno y borde del recorte.
    ctx.save();
    ctx.beginPath();
    trace(cropPts);
    ctx.fillStyle = 'rgba(53, 224, 194, 0.13)';
    ctx.fill();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(2, 12, 15, 0.78)';
    ctx.lineWidth = 4.2 * lineScale;
    ctx.stroke();
    ctx.strokeStyle = '#35e0c2';
    ctx.lineWidth = 1.75 * lineScale;
    ctx.stroke();
    ctx.restore();

    // Esquinas en forma de escuadra.
    const cropW = Math.hypot(cropPts[1].x - cropPts[0].x, cropPts[1].y - cropPts[0].y);
    const cropH = Math.hypot(cropPts[3].x - cropPts[0].x, cropPts[3].y - cropPts[0].y);
    const arm = Math.max(9, Math.min(cropW, cropH) * 0.15);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(2, 12, 15, 0.8)';
    ctx.lineWidth = 7 * lineScale;
    const segments = [];
    for (let i = 0; i < 4; i += 1) {
      const corner = cropPts[i];
      const next = cropPts[(i + 1) % 4];
      const prev = cropPts[(i + 3) % 4];
      const dn = { x: next.x - corner.x, y: next.y - corner.y };
      const dp = { x: prev.x - corner.x, y: prev.y - corner.y };
      const ln = Math.hypot(dn.x, dn.y) || 1;
      const lp = Math.hypot(dp.x, dp.y) || 1;
      segments.push([
        corner.x + (dn.x / ln) * Math.min(arm, ln), corner.y + (dn.y / ln) * Math.min(arm, ln),
        corner.x, corner.y,
        corner.x + (dp.x / lp) * Math.min(arm, lp), corner.y + (dp.y / lp) * Math.min(arm, lp),
      ]);
    }
    for (const s of segments) {
      ctx.beginPath();
      ctx.moveTo(s[0], s[1]);
      ctx.lineTo(s[2], s[3]);
      ctx.lineTo(s[4], s[5]);
      ctx.stroke();
    }
    ctx.strokeStyle = '#8dfced';
    ctx.lineWidth = 3.1 * lineScale;
    for (const s of segments) {
      ctx.beginPath();
      ctx.moveTo(s[0], s[1]);
      ctx.lineTo(s[2], s[3]);
      ctx.lineTo(s[4], s[5]);
      ctx.stroke();
    }
    ctx.restore();

    // Etiqueta discreta del recorte en la esquina superior izquierda visible.
    const label = `${formatMm(crop.w)} × ${formatMm(crop.h)} mm`;
    ctx.save();
    ctx.font = `700 ${Math.max(11, Math.round(width / 62))}px ui-sans-serif, system-ui, "Segoe UI", sans-serif`;
    const textW = ctx.measureText(label).width;
    const padX = 7 * lineScale;
    const boxH = 22 * lineScale;
    const lx = clamp(topLeft.x, 6, Math.max(6, width - textW - padX * 2 - 6));
    // Por defecto va fuera del recorte (encima); solo se mete dentro si no cabe arriba.
    let ly = topLeft.y - boxH - 6 * lineScale;
    if (ly < 4) ly = Math.min(height - boxH - 4, topLeft.y + 6 * lineScale);
    ctx.fillStyle = 'rgba(4, 13, 18, 0.82)';
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(lx, ly, textW + padX * 2, boxH, 6 * lineScale);
    else ctx.rect(lx, ly, textW + padX * 2, boxH);
    ctx.fill();
    ctx.fillStyle = '#d9fff9';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, lx + padX, ly + boxH / 2 + 0.5);
    ctx.restore();
  }

  /* ------------------------------------------------------------------------
   * 4.5 Carga y análisis de PDFs
   * ---------------------------------------------------------------------- */

  function applyViewUI() {
    const isFinal = state.view === 'final';
    el.tabOriginal.setAttribute('aria-selected', isFinal ? 'false' : 'true');
    el.tabFinal.setAttribute('aria-selected', isFinal ? 'true' : 'false');
    el.tabOriginal.tabIndex = isFinal ? -1 : 0;
    el.tabFinal.tabIndex = isFinal ? 0 : -1;
    el.originalStack.hidden = isFinal;
    el.finalStack.hidden = !isFinal;
    el.previewLegend.hidden = isFinal;
  }

  function isPdfFile(file) {
    if (!file) return false;
    const name = String(file.name || '').toLowerCase();
    return file.type === 'application/pdf' || name.endsWith('.pdf');
  }

  function openFilePicker() {
    if (!state.libsReady) {
      showToast('Las librerías de PDF aún no están disponibles. Comprueba tu conexión en la primera visita y pulsa «Reintentar».', 'error');
      return;
    }
    if (state.busy) {
      showToast('Espera a que termine la tarea actual antes de añadir más PDFs.', 'info', { duration: 3200 });
      return;
    }
    el.fileInput.click();
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (!state.libsReady) {
      showToast('Las librerías de PDF aún no están disponibles. Comprueba tu conexión en la primera visita y pulsa «Reintentar».', 'error');
      return;
    }
    if (state.busy) {
      showToast('Espera a que termine la tarea actual antes de añadir más PDFs.', 'info', { duration: 3200 });
      return;
    }

    const pdfFiles = files.filter(isPdfFile);
    const skipped = files.length - pdfFiles.length;
    if (!pdfFiles.length) {
      showToast('Selecciona etiquetas en formato PDF (.pdf).', 'error');
      return;
    }

    const wasEmpty = state.items.length === 0;
    const added = [];
    const errors = [];
    let filesOk = 0;
    setBusy(pdfFiles.length === 1 ? 'Analizando PDF…' : `Analizando ${pdfFiles.length} PDFs…`);

    for (let i = 0; i < pdfFiles.length; i += 1) {
      const file = pdfFiles[i];
      setBusyText(pdfFiles.length === 1 ? `Analizando «${file.name}»…` : `Analizando ${i + 1} de ${pdfFiles.length}: «${file.name}»`);
      const fileId = state.nextFileId;
      state.nextFileId += 1;
      const startId = state.nextId;
      try {
        const buffer = await file.arrayBuffer();
        if (!buffer.byteLength) throw new Error('El archivo está vacío.');
        const items = await analyzePdf(new Uint8Array(buffer), { fileName: file.name, fileId }, {
          startId,
          documentOptions: getDocumentOptions(),
        });
        if (!items.length) throw new Error('El PDF no contiene páginas.');
        state.nextId = startId + items.length;
        filesOk += 1;
        added.push(...items);
      } catch (error) {
        errors.push({ name: file.name, error });
      }
    }

    if (added.length) {
      state.items.push(...added);
      state.activeId = added[0].id;
      if (wasEmpty) {
        applyViewUI();
        showWorkspace(true);
      }
    }
    setBusy(null);
    rebuildBatch();

    if (added.length) {
      syncUI();
      invalidatePreview(0);
      if (wasEmpty) {
        window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });
      }

      const methods = added.reduce((acc, item) => {
        acc[item.detection.method] = (acc[item.detection.method] || 0) + 1;
        return acc;
      }, {});
      if (added.length === 1) {
        const item = added[0];
        if (item.detection.method === 'vector') {
          showToast(`«${item.fileName}» lista: marco vectorial detectado y etiqueta orientada.`, 'success');
        } else if (item.detection.method === 'fallback') {
          showToast(`«${item.fileName}» lista con el marco A4 exacto (PDF sin marco vectorial). Revisa la vista previa.`, 'info', { duration: 6000 });
        } else {
          showToast(`«${item.fileName}» añadida sin marco detectable. Ajusta el recorte con los sliders.`, 'info', { duration: 6000 });
        }
      } else {
        const parts = [];
        if (methods.vector) parts.push(`${methods.vector} con marco vectorial`);
        if (methods.fallback) parts.push(`${methods.fallback} con marco A4`);
        if (methods.none) parts.push(`${methods.none} sin marco`);
        const prefix = filesOk === 1 ? `«${pdfFiles[0].name}»` : `${filesOk} PDFs`;
        showToast(`${added.length} etiquetas añadidas de ${prefix} (${parts.join(', ')}).`, methods.none ? 'info' : 'success', { duration: 5400 });
      }
    }

    if (skipped > 0) {
      showToast(`${skipped} archivo${skipped > 1 ? 's' : ''} ignorado${skipped > 1 ? 's' : ''}: solo se admiten PDFs.`, 'info', { duration: 4200 });
    }
    errors.slice(0, 3).forEach(({ name, error }) => {
      showToast(`No se pudo leer «${name}»: ${friendlyError(error)}.`, 'error');
    });
    if (errors.length > 3) {
      showToast(`Otros ${errors.length - 3} archivos tampoco se pudieron leer.`, 'error');
    }
  }

  /* ------------------------------------------------------------------------
   * 4.6 Descarga (PDF individual o ZIP)
   * ---------------------------------------------------------------------- */

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 45000);
  }

  async function handleDownload() {
    if (state.busy || !state.libsReady) return;
    const items = state.items.slice();
    if (!items.length) return;
    setBusy(items.length === 1 ? 'Generando el PDF recortado…' : `Generando el ZIP con ${items.length} etiquetas…`);
    try {
      if (items.length === 1) {
        const bytes = await buildCroppedPdf(items[0]);
        const filename = outputPdfName(items[0]);
        triggerDownload(new Blob([bytes], { type: 'application/pdf' }), filename);
        showToast(`PDF descargado: ${filename}`, 'success');
      } else {
        const result = await buildZipArchive(items);
        const blob = result instanceof Blob ? result : new Blob([result]);
        const zipBlob = blob.type === 'application/zip' ? blob : new Blob([blob], { type: 'application/zip' });
        triggerDownload(zipBlob, ZIP_FILE_NAME);
        showToast(`ZIP descargado: ${ZIP_FILE_NAME} (${items.length} PDFs + lote combinado).`, 'success', { duration: 5200 });
      }
    } catch (error) {
      showToast(`No se pudo generar la descarga: ${friendlyError(error)}.`, 'error');
    } finally {
      setBusy(null);
    }
  }

  /* ------------------------------------------------------------------------
   * 4.7 Impresión nativa (iframe oculto con Blob URL)
   * ---------------------------------------------------------------------- */

  function openPrintFrame(url) {
    return new Promise((resolve, reject) => {
      const frame = el.printFrame;
      let settled = false;
      let launched = false;
      let timer = 0;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(result);
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(error);
      };
      const openFallbackTab = () => {
        try {
          const opened = window.open(url, '_blank', 'noopener');
          return !!opened;
        } catch {
          return false;
        }
      };
      const launch = () => {
        window.setTimeout(() => {
          if (settled) return;
          try {
            const win = frame.contentWindow;
            if (!win) throw new Error('El navegador no expone el marco de impresión.');
            win.focus();
            win.print();
            finish({ fallback: false });
          } catch (error) {
            if (openFallbackTab()) finish({ fallback: true });
            else fail(error);
          }
        }, 420);
      };

      timer = window.setTimeout(() => {
        if (settled) return;
        if (openFallbackTab()) finish({ fallback: true });
        else fail(new Error('El visor PDF del navegador no respondió.'));
      }, 9000);

      frame.onload = () => {
        if (settled || launched) return;
        launched = true;
        launch();
      };
      frame.onerror = () => fail(new Error('No se pudo cargar el PDF en el marco de impresión.'));
      frame.src = url;
    });
  }

  async function handlePrint() {
    if (state.busy || !state.libsReady) return;
    const items = state.items.slice();
    if (!items.length) return;
    setBusy(items.length > 1 ? `Montando el PDF con las ${items.length} etiquetas…` : 'Preparando la etiqueta para imprimir…');
    let url = null;
    try {
      const bytes = await buildCombinedPdf(items);
      const blob = new Blob([bytes], { type: 'application/pdf' });
      url = URL.createObjectURL(blob);
      setBusy(null);
      const result = await openPrintFrame(url);
      if (result && result.fallback) {
        showToast('El navegador no permitió imprimir dentro de la app: abrimos el PDF en una pestaña nueva. Pulsa Ctrl/Cmd + P y elige papel de 100 × 150 mm.', 'info', { duration: 9000 });
      } else {
        showToast(items.length > 1
          ? `Diálogo abierto con ${items.length} etiquetas. Elige la PL80E, papel 100 × 150 mm, márgenes «ninguno» y escala 100 %.`
          : 'Diálogo de impresión abierto. Elige la PL80E, papel 100 × 150 mm, márgenes «ninguno» y escala 100 %.', 'info', { duration: 8000 });
      }
      // Libera el visor PDF incrustado y el Blob cuando ya no hace falta.
      window.setTimeout(() => {
        if (!url) return;
        try {
          if (el.printFrame.getAttribute('src') === url) {
            el.printFrame.onload = null;
            el.printFrame.removeAttribute('src');
          }
        } catch { /* noop */ }
        URL.revokeObjectURL(url);
      }, 90000);
    } catch (error) {
      setBusy(null);
      if (url) URL.revokeObjectURL(url);
      showToast(`No se pudo preparar la impresión: ${friendlyError(error)}.`, 'error');
    }
  }

  /* ------------------------------------------------------------------------
   * 4.8 USB directo · WebUSB + TSPL
   * ---------------------------------------------------------------------- */

  function usbUnsupportedReason() {
    if (typeof navigator === 'undefined' || !navigator.usb) {
      return 'USB directo no está disponible en este navegador. Usa Chrome o Edge (escritorio o Android) o descarga el PDF para imprimirlo desde el visor.';
    }
    if (!window.isSecureContext) {
      return 'USB directo necesita un contexto seguro (HTTPS o localhost). Abre la app desde HTTPS o localhost, o descarga el PDF.';
    }
    return '';
  }

  function setUsbStatus(text, dotState) {
    el.usbPanel.hidden = false;
    el.usbStatusText.textContent = text;
    el.usbDot.dataset.state = dotState || 'idle';
    el.usbDisconnectBtn.hidden = !(state.usb.connected && !state.usb.busy);
  }

  function setUsbProgress(percent, visible) {
    const value = clamp(percent, 0, 100);
    el.usbProgress.hidden = !visible;
    el.usbProgress.setAttribute('aria-valuenow', String(Math.round(value)));
    el.usbProgressBar.style.width = visible ? `${value}%` : '0%';
  }

  function findUsbBulkOut(device) {
    const configuration = device && device.configuration;
    if (!configuration || !Array.isArray(configuration.interfaces)) return null;
    const candidates = [];
    for (const iface of configuration.interfaces) {
      const alternates = Array.isArray(iface.alternates) ? iface.alternates : (iface.alternate ? [iface.alternate] : []);
      for (const alt of alternates) {
        const endpoints = Array.isArray(alt.endpoints) ? alt.endpoints : [];
        for (const endpoint of endpoints) {
          if (endpoint.direction === 'out' && endpoint.type === 'bulk') {
            candidates.push({
              interfaceNumber: iface.interfaceNumber,
              alternateSetting: alt.alternateSetting,
              interfaceClass: alt.interfaceClass,
              endpointNumber: endpoint.endpointNumber,
            });
          }
        }
      }
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => Number(b.interfaceClass === 7) - Number(a.interfaceClass === 7));
    return candidates[0];
  }

  async function ensureUsbConnection() {
    if (state.usb.connected && state.usb.device && state.usb.device.opened) return state.usb;
    let device = state.usb.device;
    if (!device) {
      setUsbStatus('Selecciona tu PL80E en la ventana del navegador…', 'connecting');
      const usb = navigator.usb;
      device = await usb.requestDevice({ filters: [] });
    }
    if (!device) {
      const error = new Error('No se seleccionó ninguna impresora.');
      error.name = 'NotFoundError';
      throw error;
    }

    setUsbStatus('Abriendo la impresora USB…', 'connecting');
    try {
      if (!device.opened) await device.open();
      if (!device.configuration) {
        const configs = Array.isArray(device.configurations) ? device.configurations : [];
        await device.selectConfiguration(configs.length ? configs[0].configurationValue : 1);
      }
      const candidate = findUsbBulkOut(device);
      if (!candidate) {
        throw new Error('La impresora no expone ninguna interfaz USB con salida bulk.');
      }
      await device.claimInterface(candidate.interfaceNumber);

      const iface = device.configuration
        ? device.configuration.interfaces.find((entry) => entry.interfaceNumber === candidate.interfaceNumber)
        : null;
      const currentAlt = iface && iface.alternate ? iface.alternate.alternateSetting : 0;
      if (candidate.alternateSetting !== currentAlt) {
        try {
          await device.selectAlternateInterface(candidate.interfaceNumber, candidate.alternateSetting);
        } catch {
          // Si el endpoint ya está activo en la alternativa actual, seguimos.
        }
      }

      state.usb.device = device;
      state.usb.endpointNumber = candidate.endpointNumber;
      state.usb.interfaceNumber = candidate.interfaceNumber;
      state.usb.connected = true;
      return state.usb;
    } catch (error) {
      try { await device.close(); } catch { /* noop */ }
      if (state.usb.device === device) state.usb.device = null;
      state.usb.connected = false;
      state.usb.endpointNumber = null;
      state.usb.interfaceNumber = null;
      throw error;
    }
  }

  async function releaseUsbConnection(showStatus = true) {
    const device = state.usb.device;
    const wasConnected = state.usb.connected;
    const interfaceNumber = state.usb.interfaceNumber;
    state.usb.device = null;
    state.usb.connected = false;
    state.usb.endpointNumber = null;
    state.usb.interfaceNumber = null;
    if (device) {
      if (wasConnected && interfaceNumber !== null) {
        try { await device.releaseInterface(interfaceNumber); } catch { /* noop */ }
      }
      try { if (device.opened) await device.close(); } catch { /* noop */ }
    }
    if (showStatus) {
      setUsbStatus(wasConnected ? 'Impresora desconectada.' : 'Sin impresora conectada.', 'idle');
      setUsbProgress(0, false);
    }
    el.usbDisconnectBtn.hidden = true;
  }

  function humanUsbError(error) {
    const name = error && error.name ? error.name : '';
    const message = error && error.message ? String(error.message) : String(error || '');
    if (name === 'NotFoundError' || name === 'AbortError') return 'No se seleccionó ninguna impresora.';
    if (name === 'SecurityError') return 'El navegador ha bloqueado el acceso USB. Comprueba que la app se abre en HTTPS o localhost y que has concedido el permiso.';
    if (/interfaz USB con salida bulk/i.test(message)) {
      return 'La impresora no expone una salida USB bulk utilizable. Prueba con otro cable o puerto, o usa el diálogo de impresión.';
    }
    if (name === 'InvalidStateError' || /claim|access|open|busy|in use/i.test(message)) {
      return 'No se pudo abrir la impresora USB. En Windows puede hacer falta instalar el driver WinUSB (por ejemplo con Zadig); cierra también otros programas que la estén usando.';
    }
    if (name === 'NetworkError' || /transfer|disconnect|stall|babble|USBDI|USB_WRITE/i.test(message)) {
      return 'Se perdió la comunicación con la impresora durante el envío. Comprueba el cable y que siga encendida; vuelve a pulsar «USB directo».';
    }
    return `No se pudo enviar por USB: ${message || 'error desconocido'}.`;
  }

  async function sendUsbBuffer(device, endpointNumber, buffer, onBytes) {
    let offset = 0;
    while (offset < buffer.length) {
      const end = Math.min(offset + TSPL.CHUNK_SIZE, buffer.length);
      const chunk = buffer.subarray(offset, end);
      const result = await device.transferOut(endpointNumber, chunk);
      const written = result && Number.isFinite(result.bytesWritten) ? result.bytesWritten : 0;
      if (!result || result.status !== 'ok' || written <= 0) {
        const error = new Error(`Transferencia USB incompleta (${result ? result.status : 'sin respuesta'}).`);
        error.name = 'NetworkError';
        throw error;
      }
      offset += written;
      if (onBytes) onBytes(written);
    }
  }

  async function sendUsbParts(device, endpointNumber, parts, onBytes) {
    await sendUsbBuffer(device, endpointNumber, parts.header, onBytes);
    await sendUsbBuffer(device, endpointNumber, parts.data, onBytes);
    await sendUsbBuffer(device, endpointNumber, parts.footer, onBytes);
  }

  /** Genera el PDF recortado de una etiqueta y lo rasteriza a 800 × 1200 px, 1 bit. */
  async function rasterizeItemToBitmap(item) {
    const pdfBytes = await buildCroppedPdf(item);
    const task = beginPdfDocument(pdfBytes);
    try {
      const doc = await task.promise;
      const page = await doc.getPage(1);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(TSPL.RASTER_WIDTH / baseVp.width, TSPL.RASTER_HEIGHT / baseVp.height);
      const vp = page.getViewport({ scale });
      const tempW = clamp(Math.round(vp.width), 1, TSPL.RASTER_WIDTH);
      const tempH = clamp(Math.round(vp.height), 1, TSPL.RASTER_HEIGHT);

      const temp = document.createElement('canvas');
      temp.width = tempW;
      temp.height = tempH;
      const tctx = temp.getContext('2d');
      tctx.save();
      tctx.fillStyle = '#ffffff';
      tctx.fillRect(0, 0, tempW, tempH);
      tctx.restore();
      await page.render({ canvasContext: tctx, viewport: vp, background: '#ffffff' }).promise;

      const out = document.createElement('canvas');
      out.width = TSPL.RASTER_WIDTH;
      out.height = TSPL.RASTER_HEIGHT;
      const octx = out.getContext('2d', { willReadFrequently: true });
      octx.fillStyle = '#ffffff';
      octx.fillRect(0, 0, TSPL.RASTER_WIDTH, TSPL.RASTER_HEIGHT);
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = 'high';
      const dx = Math.round((TSPL.RASTER_WIDTH - tempW) / 2);
      const dy = Math.round((TSPL.RASTER_HEIGHT - tempH) / 2);
      octx.drawImage(temp, dx, dy);

      const rgba = octx.getImageData(0, 0, TSPL.RASTER_WIDTH, TSPL.RASTER_HEIGHT).data;
      return packBitmap1Bit(rgba, TSPL.RASTER_WIDTH, TSPL.RASTER_HEIGHT, TSPL.THRESHOLD);
    } finally {
      try { await task.destroy(); } catch { /* noop */ }
    }
  }

  async function handleUsb() {
    if (state.busy || state.usb.busy || !state.items.length) return;
    const reason = usbUnsupportedReason();
    if (reason) {
      setUsbStatus(reason, 'error');
      el.usbDisconnectBtn.hidden = true;
      showToast(reason, 'error', { duration: 7000 });
      return;
    }
    if (!state.libsReady) return;

    const items = state.items.slice();
    state.usb.busy = true;
    setUsbProgress(0, false);
    setBusy(items.length > 1 ? `Preparando ${items.length} etiquetas para USB…` : 'Preparando la etiqueta para USB…');
    try {
      await ensureUsbConnection();
      const emptyBitmap = new Uint8Array(TSPL.BYTES_PER_ROW * TSPL.RASTER_HEIGHT);
      const bytesPerJob = tsplJobBytes(buildTsplParts(emptyBitmap, TextEncoder));
      const totalBytes = bytesPerJob * items.length;
      let sentBytes = 0;
      setUsbProgress(0, true);

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        setUsbStatus(`Rasterizando etiqueta ${i + 1} de ${items.length} (800 × 1200 px, 1 bit)…`, 'busy');
        const bitmap = await rasterizeItemToBitmap(item);
        const parts = buildTsplParts(bitmap, TextEncoder);
        setUsbStatus(`Enviando etiqueta ${i + 1} de ${items.length} a la PL80E…`, 'busy');
        await sendUsbParts(state.usb.device, state.usb.endpointNumber, parts, (written) => {
          sentBytes += written;
          setUsbProgress((sentBytes / totalBytes) * 100, true);
        });
      }

      setUsbProgress(100, true);
      setUsbStatus(items.length > 1
        ? `${items.length} etiquetas enviadas. La impresora debería empezar a imprimir.`
        : 'Etiqueta enviada. La impresora debería empezar a imprimir.', 'connected');
      showToast(items.length > 1
        ? `${items.length} etiquetas enviadas por USB a la PL80E.`
        : 'Etiqueta enviada por USB a la PL80E.', 'success');
    } catch (error) {
      const cancelled = error && (error.name === 'NotFoundError' || error.name === 'AbortError');
      if (cancelled) {
        setUsbStatus('No se seleccionó ninguna impresora. Pulsa «USB directo» para intentarlo de nuevo.', 'idle');
        setUsbProgress(0, false);
      } else {
        const message = humanUsbError(error);
        if (state.usb.device) await releaseUsbConnection(false);
        setUsbStatus(message, 'error');
        setUsbProgress(0, false);
        showToast(message, 'error');
      }
    } finally {
      state.usb.busy = false;
      setBusy(null);
      el.usbDisconnectBtn.hidden = !state.usb.connected;
      syncActionButtons();
    }
  }

  function initUsb() {
    state.usb.supported = typeof navigator !== 'undefined' && !!navigator.usb && window.isSecureContext;
    if (!state.usb.supported) {
      const reason = usbUnsupportedReason();
      el.usbFineprint.textContent = reason;
    } else {
      navigator.usb.addEventListener('disconnect', (event) => {
        if (state.usb.device && event.device === state.usb.device) {
          state.usb.device = null;
          state.usb.connected = false;
          state.usb.endpointNumber = null;
          state.usb.interfaceNumber = null;
          if (!state.usb.busy) {
            setUsbStatus('La impresora USB se ha desconectado.', 'idle');
            setUsbProgress(0, false);
            showToast('La impresora USB se ha desconectado.', 'info', { duration: 3600 });
          }
          el.usbDisconnectBtn.hidden = true;
        }
      });
    }
    el.usbBtn.addEventListener('click', handleUsb);
    el.usbDisconnectBtn.addEventListener('click', async () => {
      if (state.usb.busy) return;
      await releaseUsbConnection(true);
      showToast('Impresora USB desconectada.', 'info', { duration: 3000 });
    });
  }

  /* ------------------------------------------------------------------------
   * 4.9 Red, instalación, ayuda, arrastrar y soltar
   * ---------------------------------------------------------------------- */

  function updateNetworkStatus(announce = false) {
    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    el.netPill.dataset.state = online ? 'online' : 'offline';
    el.netText.textContent = online ? 'Online' : 'Sin conexión';
    el.netPill.title = online
      ? 'Conexión disponible'
      : 'Sin conexión: la app sigue funcionando con lo ya cargado en el dispositivo';
    if (announce) {
      showToast(online
        ? 'De nuevo en línea.'
        : 'Sin conexión. La app sigue funcionando en local con lo que ya tiene cargado.', online ? 'info' : 'info', { duration: 3600 });
    }
  }

  function initNetwork() {
    updateNetworkStatus(false);
    window.addEventListener('online', () => updateNetworkStatus(true));
    window.addEventListener('offline', () => updateNetworkStatus(true));
  }

  function initInstall() {
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      state.installPrompt = event;
      el.installBtn.hidden = false;
    });
    el.installBtn.addEventListener('click', async () => {
      const promptEvent = state.installPrompt;
      if (!promptEvent) {
        el.installBtn.hidden = true;
        return;
      }
      state.installPrompt = null;
      el.installBtn.hidden = true;
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        if (choice && choice.outcome !== 'accepted') {
          showToast('Instalación cancelada. Puedes instalarla más tarde desde el menú del navegador.', 'info', { duration: 3600 });
        }
      } catch {
        /* El navegador gestiona el diálogo; si falla, no bloqueamos la app. */
      }
    });
    window.addEventListener('appinstalled', () => {
      state.installPrompt = null;
      el.installBtn.hidden = true;
      showToast('RecortePL80E se ha instalado como aplicación.', 'success');
    });
  }

  function openHelp() {
    const dialog = el.helpDialog;
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeHelp() {
    const dialog = el.helpDialog;
    if (!dialog) return;
    if (typeof dialog.close === 'function') {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  function initHelp() {
    el.helpBtn.addEventListener('click', openHelp);
    el.helpClose.addEventListener('click', closeHelp);
    el.helpDone.addEventListener('click', closeHelp);
    el.helpDialog.addEventListener('click', (event) => {
      if (event.target !== el.helpDialog) return;
      const rect = el.helpDialog.getBoundingClientRect();
      const outside = event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom;
      if (outside) closeHelp();
    });
  }

  function initDragAndDrop() {
    const showDrop = (show) => {
      el.dropOverlay.hidden = !show;
      el.dropzone.classList.toggle('is-over', show);
      document.body.classList.toggle('is-dragging', show);
    };
    const hasFiles = (event) => {
      const dt = event.dataTransfer;
      if (!dt) return false;
      const types = dt.types;
      if (!types) return false;
      for (let i = 0; i < types.length; i += 1) {
        if (types[i] === 'Files') return true;
      }
      return false;
    };
    const reset = () => {
      state.dragDepth = 0;
      showDrop(false);
    };

    window.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      state.dragDepth += 1;
      showDrop(true);
    });
    window.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      if (state.dragDepth === 0) state.dragDepth = 1;
      showDrop(true);
    });
    window.addEventListener('dragleave', (event) => {
      if (!hasFiles(event) && state.dragDepth === 0) return;
      state.dragDepth = Math.max(0, state.dragDepth - 1);
      if (state.dragDepth === 0) showDrop(false);
    });
    window.addEventListener('drop', (event) => {
      const dt = event.dataTransfer;
      const files = dt && dt.files ? dt.files : null;
      if (files && files.length) {
        event.preventDefault();
        reset();
        handleFiles(files);
      } else if (hasFiles(event)) {
        event.preventDefault();
        reset();
      }
    });
    window.addEventListener('blur', () => { if (state.dragDepth > 0) reset(); });
    document.addEventListener('dragend', reset);
  }

  function initServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const host = location.hostname;
    const secure = window.isSecureContext || host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    if (!secure) return;

    state.sw.hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!state.sw.hadController) {
        // Primera instalación: clients.claim() toma el control sin recargar.
        state.sw.hadController = true;
        return;
      }
      if (state.sw.reloading) return;
      state.sw.reloading = true;
      location.reload();
    });

    const offerUpdate = (worker) => {
      if (!worker) return;
      showToast('Hay una versión nueva de RecortePL80E disponible.', 'info', {
        duration: 14000,
        actionLabel: 'Actualizar',
        onAction: () => {
          try { worker.postMessage({ type: 'SKIP_WAITING' }); } catch { /* noop */ }
        },
      });
    };

    const register = () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).then((registration) => {
        state.sw.registration = registration;
        if (registration.waiting) offerUpdate(registration.waiting);
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(worker);
          });
        });
      }).catch((error) => {
        console.warn('[PWA] No se pudo registrar el service worker:', error);
      });
    };

    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }

  /* ------------------------------------------------------------------------
   * 4.10 Enganche de eventos y arranque
   * ---------------------------------------------------------------------- */

  function initFatalBanner() {
    el.fatalBanner.hidden = state.libsReady;
    el.fatalRetry.addEventListener('click', () => location.reload());
  }

  function bindEvents() {
    el.dropzone.addEventListener('click', openFilePicker);
    el.dropzone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        openFilePicker();
      }
    });
    el.addFilesBtn.addEventListener('click', openFilePicker);
    el.fileInput.addEventListener('change', () => {
      const files = Array.from(el.fileInput.files || []);
      el.fileInput.value = '';
      if (files.length) handleFiles(files);
    });

    for (const input of el.modeInputs) input.addEventListener('change', onModeChange);
    for (const range of Object.values(el.ranges)) range.addEventListener('input', onSliderInput);
    el.resetBtn.addEventListener('click', onReset);
    el.rotateBtn.addEventListener('click', onRotate);
    el.autoRotationBtn.addEventListener('click', onAutoRotation);

    const tabs = [el.tabOriginal, el.tabFinal];
    el.tabOriginal.addEventListener('click', () => setView('original'));
    el.tabFinal.addEventListener('click', () => setView('final'));
    tabs.forEach((tab, index) => {
      tab.addEventListener('keydown', (event) => {
        let target = null;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') target = tabs[(index + 1) % tabs.length];
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') target = tabs[(index - 1 + tabs.length) % tabs.length];
        else if (event.key === 'Home') target = tabs[0];
        else if (event.key === 'End') target = tabs[tabs.length - 1];
        if (!target) return;
        event.preventDefault();
        setView(target === el.tabFinal ? 'final' : 'original');
        target.focus();
      });
    });

    el.printBtn.addEventListener('click', handlePrint);
    el.downloadBtn.addEventListener('click', handleDownload);
  }

  function initLocalServerHeartbeat() {
    // Solo con el servidor local del instalador (servidor.ps1): mantiene el
    // proceso vivo mientras la ventana de la app siga abierta. Al cerrarla,
    // los latidos cesan y el servidor se apaga solo tras unos segundos.
    const localHost = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
    const port = Number(location.port);
    if (!localHost || !Number.isInteger(port) || port < 8765 || port > 8835) return;
    const ping = () => {
      fetch('__ping', { cache: 'no-store', keepalive: true }).catch(() => {});
    };
    ping();
    window.setInterval(ping, 4000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) ping();
    });
  }

  function boot() {
    cacheElements();
    state.libsReady = !!(globalThis.PDFLib && globalThis.pdfjsLib && globalThis.JSZip);
    if (el.appVersion) el.appVersion.textContent = `v${APP_VERSION}`;
    if (state.libsReady) {
      try {
        globalThis.pdfjsLib.GlobalWorkerOptions.workerSrc = CDN.pdfWorker;
      } catch { /* noop */ }
    }

    applyViewUI();
    showWorkspace(false);
    setBusy(null);
    initFatalBanner();
    initNetwork();
    initInstall();
    initHelp();
    initUsb();
    initDragAndDrop();
    initServiceWorker();
    initLocalServerHeartbeat();
    bindEvents();
    syncActionButtons();

    if (new URLSearchParams(location.search).has('debug')) {
      window.__recorteDebug = Object.assign({}, publicApi, {
        getState: () => state,
        getActiveItem,
        analyzeAndLoad: handleFiles,
      });
    }
  }

  /* ========================================================================
   * 5. EXPORTACIONES PARA TESTS (Node) Y ARRANQUE (navegador)
   * ====================================================================== */

  const publicApi = {
    APP_VERSION,
    CDN,
    A4,
    FALLBACK_FRAME,
    INNER_REFERENCE_X,
    CROP_MARGIN,
    FRAME_RULES,
    TSPL,
    ZIP_COMBINED_NAME,
    ZIP_FILE_NAME,
    clamp,
    normalizeRotation,
    identityMatrix,
    multiplyMatrices,
    applyMatrix,
    normalizeView,
    displayedDims,
    autoRotation,
    clampCrop,
    expectedInnerX,
    computeCrop,
    finalRotation,
    specFromItem,
    evaluateFrameSize,
    extractVectorGeometry,
    findInnerDivider,
    findRectanglesFromSeparateLines,
    isA4View,
    detectFrameFromGeometry,
    getPageView,
    detectPage,
    analyzePdf,
    buildPdfFromSpecs,
    buildCroppedPdf,
    buildCombinedPdf,
    sanitizeFileBase,
    outputPdfName,
    zipEntryName,
    buildZipArchive,
    packBitmap1Bit,
    tsplHeaderText,
    TSPL_FOOTER_TEXT,
    buildTsplParts,
    tsplJobBytes,
    formatNumber,
    formatPt,
    formatMm,
    methodLabel,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = publicApi;
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    boot();
  }
})();
