/**
 * Instalador / desinstalador personalizado de RecortePL80E.
 * Usa la API global de Tauri v2 (withGlobalTauri) y comandos Rust propios.
 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const tauri = window.__TAURI__ || null;
  const invoke =
    tauri && tauri.core && typeof tauri.core.invoke === 'function'
      ? tauri.core.invoke.bind(tauri.core)
      : null;
  const escuchar =
    tauri && tauri.event && typeof tauri.event.listen === 'function'
      ? tauri.event.listen.bind(tauri.event)
      : null;

  const PASOS_INSTALAR = {
    etiquetas: [
      'Preparando la instalación',
      'Copiando RecortePL80E',
      'Creando accesos directos',
      'Registrando en Windows',
    ],
    fines: [20, 60, 80, 100],
    titulo: 'Instalando RecortePL80E',
    mensajeInicial: 'Preparando la instalación…',
  };

  const PASOS_DESINSTALAR = {
    etiquetas: [
      'Comprobando la instalación',
      'Eliminando accesos directos',
      'Limpiando el registro de Windows',
      'Eliminando archivos de la aplicación',
    ],
    fines: [15, 38, 58, 100],
    titulo: 'Desinstalando RecortePL80E',
    mensajeInicial: 'Comprobando la instalación…',
  };

  const estado = {
    datos: null,
    modo: 'instalar',
    destino: '',
    ocupado: false,
    resultado: null,
    accesoEscritorio: true,
    vistaActual: 'vista-instalar',
    progreso: 0,
  };

  const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function mensajeError(error) {
    if (typeof error === 'string' && error.trim()) return error;
    if (error && typeof error.message === 'string' && error.message.trim()) {
      return error.message;
    }
    if (error === null || error === undefined) return 'Error desconocido.';
    return String(error);
  }

  function mostrarVista(id) {
    document.querySelectorAll('[data-vista]').forEach((vista) => {
      vista.hidden = vista.id !== id;
    });
    estado.vistaActual = id;
  }

  function aplicarVersion(version) {
    const texto = version || '1.2.1';
    const chip = $('chip-version');
    if (chip) chip.textContent = `v${texto}`;
    const antetituloInstalar = $('antetitulo-instalar');
    if (antetituloInstalar) antetituloInstalar.textContent = `Instalador · v${texto}`;
    const antetituloDesinstalar = document.querySelector('#vista-desinstalar .antetitulo');
    if (antetituloDesinstalar) antetituloDesinstalar.textContent = `Desinstalador · v${texto}`;
  }

  function renderDestino() {
    const ruta = $('ruta-destino');
    if (ruta) ruta.textContent = estado.destino;
  }

  function combinarRutaSeleccionada(seleccion) {
    const ruta = String(seleccion || '').trim();
    if (!ruta) return '';
    const limpia = ruta.replace(/[\\/]+$/, '');
    if (!limpia) return '';
    const partes = limpia.split(/[\\/]/);
    const ultimo = partes[partes.length - 1] || '';
    if (ultimo.toLowerCase() === 'recortepl80e') return limpia;
    const separador = limpia.includes('\\') ? '\\' : '/';
    return `${limpia}${separador}RecortePL80E`;
  }

  function prepararPasos(etiquetas, fines) {
    const lista = $('lista-pasos');
    if (!lista) return;
    lista.replaceChildren();
    etiquetas.forEach((texto, indice) => {
      const item = document.createElement('li');
      item.className = 'paso';
      item.dataset.fin = String(fines[indice] ?? 100);

      const marca = document.createElement('span');
      marca.className = 'paso-marca';
      marca.setAttribute('aria-hidden', 'true');
      marca.innerHTML =
        '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>';

      const etiqueta = document.createElement('span');
      etiqueta.className = 'paso-texto';
      etiqueta.textContent = texto;

      item.append(marca, etiqueta);
      lista.appendChild(item);
    });
  }

  function actualizarProgreso(payload) {
    const datos = payload && typeof payload === 'object' ? payload : {};
    const porcentaje = Math.max(0, Math.min(100, Number(datos.porcentaje) || 0));
    estado.progreso = porcentaje;

    const relleno = $('progreso-relleno');
    const porcentajeTexto = $('progreso-porcentaje');
    const barra = $('barra-progreso');
    const mensaje = $('progreso-mensaje');

    if (relleno) relleno.style.width = `${porcentaje}%`;
    if (porcentajeTexto) porcentajeTexto.textContent = `${porcentaje} %`;
    if (barra) barra.setAttribute('aria-valuenow', String(porcentaje));
    if (mensaje && typeof datos.mensaje === 'string' && datos.mensaje.trim()) {
      mensaje.textContent = datos.mensaje;
    }

    const pasos = Array.from(document.querySelectorAll('#lista-pasos .paso'));
    let activoAsignado = false;
    pasos.forEach((paso) => {
      const fin = Number(paso.dataset.fin) || 100;
      const hecho = porcentaje >= fin;
      paso.classList.toggle('hecho', hecho);
      if (hecho) {
        paso.classList.remove('activo');
      } else if (!activoAsignado) {
        paso.classList.add('activo');
        activoAsignado = true;
      } else {
        paso.classList.remove('activo');
      }
    });
  }

  function prepararVistaProgreso(tipo) {
    const config = tipo === 'desinstalar' ? PASOS_DESINSTALAR : PASOS_INSTALAR;
    $('antetitulo-progreso').textContent =
      tipo === 'desinstalar' ? 'Desinstalando' : 'Instalando';
    $('titulo-progreso').textContent = config.titulo;
    $('progreso-mensaje').textContent = config.mensajeInicial;
    prepararPasos(config.etiquetas, config.fines);

    const relleno = $('progreso-relleno');
    if (relleno) {
      relleno.style.transition = 'none';
      relleno.style.width = '0%';
      void relleno.offsetWidth;
      relleno.style.transition = '';
    }
    const porcentajeTexto = $('progreso-porcentaje');
    if (porcentajeTexto) porcentajeTexto.textContent = '0 %';
    const barra = $('barra-progreso');
    if (barra) barra.setAttribute('aria-valuenow', '0');
    estado.progreso = 0;
    actualizarProgreso({ porcentaje: 0, mensaje: config.mensajeInicial });
  }

  function bloquearInterfaz(bloqueado) {
    estado.ocupado = bloqueado;
    document.body.classList.toggle('ocupado', bloqueado);
    const btnInstalar = $('btn-instalar');
    const btnDesinstalar = $('btn-desinstalar');
    const btnCambiar = $('btn-cambiar');
    if (btnInstalar) btnInstalar.disabled = bloqueado;
    if (btnDesinstalar) btnDesinstalar.disabled = bloqueado;
    if (btnCambiar) btnCambiar.disabled = bloqueado;
  }

  async function cerrar() {
    if (estado.ocupado) return;
    if (invoke) {
      try {
        await invoke('cerrar_ventana');
        return;
      } catch (_error) {
        // En un navegador de pruebas no existe la ventana Tauri.
      }
    }
    window.close();
  }

  async function minimizar() {
    if (estado.ocupado || !invoke) return;
    try {
      await invoke('minimizar_ventana');
    } catch (_error) {
      // Sin ventana nativa no hay nada que minimizar.
    }
  }

  async function cambiarCarpeta() {
    if (estado.ocupado || !invoke) return;
    try {
      const seleccion = await invoke('plugin:dialog|open', {
        options: {
          directory: true,
          multiple: false,
          title: 'Elige dónde instalar RecortePL80E',
          defaultPath: estado.destino,
        },
      });
      const ruta =
        typeof seleccion === 'string'
          ? seleccion
          : seleccion && typeof seleccion.path === 'string'
            ? seleccion.path
            : '';
      const nueva = combinarRutaSeleccionada(ruta);
      if (!nueva) return;
      estado.destino = nueva;
      renderDestino();
    } catch (error) {
      mostrarError(`No se pudo abrir el selector de carpetas: ${mensajeError(error)}`);
    }
  }

  function mostrarError(mensaje) {
    const texto = mensajeError(mensaje);
    $('titulo-error').textContent =
      estado.modo === 'desinstalar'
        ? 'No se pudo desinstalar'
        : 'No se pudo completar la instalación';
    $('error-mensaje').textContent = texto;
    mostrarVista('vista-error');
  }

  function reintentar() {
    if (estado.modo === 'desinstalar') {
      mostrarVista('vista-desinstalar');
    } else {
      mostrarVista('vista-instalar');
    }
  }

  async function instalar() {
    if (estado.ocupado || !invoke) return;
    const accesoEscritorio = $('chk-escritorio').checked;
    const iniciarAlFinal = $('chk-iniciar').checked;
    estado.accesoEscritorio = accesoEscritorio;
    estado.resultado = null;
    bloquearInterfaz(true);
    prepararVistaProgreso('instalar');
    mostrarVista('vista-progreso');

    try {
      const resultado = await invoke('instalar_app', {
        carpeta: estado.destino,
        accesoEscritorio,
        iniciarAlFinal,
      });
      estado.resultado = resultado || { carpeta: estado.destino, iniciada: false };
      actualizarProgreso({ porcentaje: 100, mensaje: 'Instalación completada' });
      await esperar(480);
      mostrarFinalInstalacion(estado.resultado, accesoEscritorio);
    } catch (error) {
      mostrarError(error);
    } finally {
      bloquearInterfaz(false);
    }
  }

  function mostrarFinalInstalacion(resultado, accesoEscritorio) {
    const iniciada = Boolean(resultado && resultado.iniciada);
    const carpeta =
      (resultado && typeof resultado.carpeta === 'string' && resultado.carpeta) ||
      estado.destino;
    const aviso = resultado && typeof resultado.mensaje === 'string' ? resultado.mensaje : '';

    $('antetitulo-final').textContent = 'Instalación completada';
    $('titulo-final').textContent = iniciada ? '¡Todo listo!' : '¡Instalación completada!';
    $('descripcion-final').textContent = iniciada
      ? 'RecortePL80E se ha instalado y se está abriendo. Ya puedes empezar a recortar tus etiquetas.'
      : 'RecortePL80E se ha instalado correctamente y ya está listo para usar.';

    $('resumen-final').hidden = false;
    $('final-accesos-fila').hidden = false;
    $('final-ruta').textContent = carpeta;
    $('final-accesos').textContent = accesoEscritorio
      ? 'Menú Inicio y Escritorio'
      : 'Menú Inicio';

    const btnPrincipal = $('btn-final-principal');
    const btnSecundario = $('btn-final-secundario');
    const icono = btnPrincipal.querySelector('svg');
    const avisoFinal = $('final-aviso');

    if (iniciada) {
      $('btn-final-principal-texto').textContent = 'Cerrar';
      btnPrincipal.dataset.accion = 'cerrar';
      if (icono) icono.style.display = 'none';
      btnSecundario.hidden = true;
      avisoFinal.hidden = true;
      $('final-nota').textContent =
        'Si la aplicación no se abre, usa el acceso directo del Menú Inicio.';
    } else {
      $('btn-final-principal-texto').textContent = 'Abrir RecortePL80E';
      btnPrincipal.dataset.accion = 'abrir';
      if (icono) icono.style.display = '';
      btnSecundario.hidden = false;
      if (aviso) {
        avisoFinal.hidden = false;
        avisoFinal.textContent = `No se pudo abrir automáticamente: ${aviso}`;
        $('final-nota').textContent =
          'Puedes intentar abrirla con el botón o desde el acceso directo.';
      } else {
        avisoFinal.hidden = true;
        $('final-nota').textContent =
          'Puedes abrir la aplicación cuando quieras desde el acceso directo.';
      }
    }

    mostrarVista('vista-final');
  }

  async function accionFinalPrincipal() {
    const boton = $('btn-final-principal');
    const accion = boton.dataset.accion || 'abrir';

    if (accion === 'cerrar') {
      await cerrar();
      return;
    }

    if (accion === 'abrir') {
      if (!invoke) {
        await cerrar();
        return;
      }
      try {
        const carpeta =
          (estado.resultado && estado.resultado.carpeta) || estado.destino;
        await invoke('abrir_app', { carpeta });
        await cerrar();
      } catch (error) {
        const avisoFinal = $('final-aviso');
        avisoFinal.hidden = false;
        avisoFinal.textContent = mensajeError(error);
      }
    }
  }

  async function desinstalar() {
    if (estado.ocupado || !invoke) return;
    bloquearInterfaz(true);
    prepararVistaProgreso('desinstalar');
    mostrarVista('vista-progreso');

    try {
      await invoke('desinstalar_app');
      actualizarProgreso({ porcentaje: 100, mensaje: 'Desinstalación completada' });
      await esperar(480);
      mostrarFinalDesinstalacion();
    } catch (error) {
      mostrarError(error);
    } finally {
      bloquearInterfaz(false);
    }
  }

  function mostrarFinalDesinstalacion() {
    $('antetitulo-final').textContent = 'Desinstalación completada';
    $('titulo-final').textContent = 'RecortePL80E se ha desinstalado';
    $('descripcion-final').textContent =
      'La aplicación, los accesos directos y el registro de Windows se han eliminado. El desinstalador terminará de limpiarse solo al cerrar esta ventana.';
    $('resumen-final').hidden = true;
    $('final-aviso').hidden = true;

    const btnPrincipal = $('btn-final-principal');
    const icono = btnPrincipal.querySelector('svg');
    $('btn-final-principal-texto').textContent = 'Cerrar';
    btnPrincipal.dataset.accion = 'cerrar';
    if (icono) icono.style.display = 'none';
    $('btn-final-secundario').hidden = true;
    $('final-nota').textContent = 'Gracias por usar RecortePL80E.';
    mostrarVista('vista-final');
  }

  function configurarModoInstalar(datos) {
    estado.destino = datos.carpetaActual || datos.carpetaPorDefecto || '';
    renderDestino();

    if (datos.yaInstalada) {
      $('aviso-actualizar').hidden = false;
      $('texto-actualizar').textContent =
        `Ya hay una instalación en ${estado.destino}. Se actualizará en esa misma carpeta.`;
      $('titulo-instalar').textContent = 'Actualizar RecortePL80E';
      $('descripcion-instalar').textContent =
        'Se reemplazará la versión instalada por esta versión nueva. Tus PDFs y etiquetas no se tocan.';
      const textoBoton = $('btn-instalar').querySelector('span');
      if (textoBoton) textoBoton.textContent = 'Actualizar RecortePL80E';
    }
    mostrarVista('vista-instalar');
  }

  function configurarModoDesinstalar(datos) {
    document.body.dataset.modo = 'desinstalar';
    $('barra-sub').textContent = 'Desinstalador';
    $('ruta-desinstalar').textContent =
      datos.carpetaActual || datos.carpetaPorDefecto || '%LOCALAPPDATA%\\RecortePL80E';
    if (!datos.yaInstalada) {
      $('titulo-desinstalar').textContent = '¿Quieres limpiar RecortePL80E?';
      $('vista-desinstalar').querySelector('.descripcion').textContent =
        'No se ha detectado una instalación activa, pero se eliminarán los accesos directos y el registro de Windows que hayan quedado de RecortePL80E.';
    }
    mostrarVista('vista-desinstalar');
  }

  async function conectarProgreso() {
    if (!escuchar) return;
    try {
      await escuchar('progreso-instalador', (evento) => {
        const payload =
          evento && typeof evento === 'object' && 'payload' in evento
            ? evento.payload
            : evento;
        actualizarProgreso(payload);
      });
    } catch (error) {
      console.warn('No se pudo conectar el progreso del instalador:', error);
    }
  }

  function conectarEventos() {
    $('btn-instalar').addEventListener('click', instalar);
    $('btn-desinstalar').addEventListener('click', desinstalar);
    $('btn-desinstalar-cancelar').addEventListener('click', cerrar);
    $('btn-cambiar').addEventListener('click', cambiarCarpeta);
    $('btn-minimizar').addEventListener('click', minimizar);
    $('btn-cerrar').addEventListener('click', cerrar);
    $('btn-final-principal').addEventListener('click', accionFinalPrincipal);
    $('btn-final-secundario').addEventListener('click', cerrar);
    $('btn-reintentar').addEventListener('click', reintentar);
    $('btn-error-cerrar').addEventListener('click', cerrar);

    document.addEventListener('keydown', (evento) => {
      if (evento.key === 'Escape' && !estado.ocupado) {
        evento.preventDefault();
        cerrar();
        return;
      }
      if (
        evento.key === 'Enter' &&
        !estado.ocupado &&
        !(evento.target instanceof HTMLButtonElement) &&
        !(evento.target instanceof HTMLInputElement)
      ) {
        if (estado.vistaActual === 'vista-instalar') {
          evento.preventDefault();
          instalar();
        } else if (estado.vistaActual === 'vista-desinstalar') {
          evento.preventDefault();
          desinstalar();
        }
      }
    });
  }

  async function iniciar() {
    conectarEventos();
    await conectarProgreso();

    if (!invoke) {
      mostrarError(
        'Este instalador debe ejecutarse como aplicación de escritorio de Windows.'
      );
      return;
    }

    try {
      const datos = await invoke('datos_iniciales');
      estado.datos = datos || {};
      estado.modo = estado.datos.modoDesinstalacion ? 'desinstalar' : 'instalar';
      document.body.dataset.modo = estado.modo;
      aplicarVersion(estado.datos.version || '1.2.1');

      if (estado.modo === 'desinstalar') {
        configurarModoDesinstalar(estado.datos);
      } else {
        configurarModoInstalar(estado.datos);
      }
    } catch (error) {
      mostrarError(`No se pudo iniciar el instalador: ${mensajeError(error)}`);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciar, { once: true });
  } else {
    iniciar();
  }
})();
