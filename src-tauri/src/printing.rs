//! Impresión nativa para RecortePL80E.
//!
//! - `listar_impresoras`: enumera las impresoras instaladas en Windows con
//!   `EnumPrintersW` (nivel 4), marca las que son PL80E y la predeterminada.
//! - `imprimir_directo_pl80e`:
//!   - `modo_tspl = true`: envía el trabajo TSPL en bruto (RAW) a la cola de
//!     impresión con `OpenPrinterW` / `StartDocPrinterW` / `WritePrinter` /
//!     `EndDocPrinter`. No requiere Zadig ni WebUSB.
//!   - `modo_tspl = false`: guarda el PDF en un archivo temporal y lo entrega
//!     al controlador de Windows mediante el verbo «printto» del shell.
//!
//! En sistemas que no son Windows se devuelve un aviso claro y no se imprime:
//! la interfaz sigue permitiendo guardar el PDF o el ZIP.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpresoraInfo {
    pub nombre: String,
    pub es_pl80e: bool,
    pub predeterminada: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListaImpresoras {
    pub impresoras: Vec<ImpresoraInfo>,
    pub recomendada: String,
    pub predeterminada: String,
    pub mensaje: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultadoImpresion {
    pub ok: bool,
    pub mensaje: String,
    pub bytes_enviados: usize,
}

/// Detecta nombres de la familia PL80E («PL80E», «PL80E (1)», «HPRT PL-80E»…).
pub fn es_nombre_pl80e(nombre: &str) -> bool {
    let normalizado: String = nombre
        .to_ascii_uppercase()
        .chars()
        .filter(|caracter| caracter.is_ascii_alphanumeric())
        .collect();
    normalizado.contains("PL80")
}

#[cfg(windows)]
mod windows_impl {
    use super::{
        es_nombre_pl80e, ImpresoraInfo, ListaImpresoras, ResultadoImpresion,
    };
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows_sys::Win32::Foundation::{
        GetLastError, ERROR_INSUFFICIENT_BUFFER, HANDLE,
    };
    use windows_sys::Win32::Graphics::Printing::{
        ClosePrinter, EndDocPrinter, EnumPrintersW, GetDefaultPrinterW, OpenPrinterW,
        StartDocPrinterW, WritePrinter, DOC_INFO_1W, PRINTER_ENUM_CONNECTIONS,
        PRINTER_ENUM_LOCAL, PRINTER_INFO_4W,
    };
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

    const SIN_IMPRESORAS: &str = "No se han encontrado impresoras instaladas en Windows. Instala el controlador de la PL80E, conéctala por USB y pulsa actualizar.";

    fn wide(valor: &str) -> Vec<u16> {
        OsStr::new(valor)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    /// Convierte un puntero UTF-16 terminado en nulo a `String`.
    unsafe fn cadena_desde_puntero(puntero: *const u16) -> String {
        if puntero.is_null() {
            return String::new();
        }
        let mut longitud = 0usize;
        while *puntero.add(longitud) != 0 {
            longitud += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(puntero, longitud))
    }

    fn mensaje_error_windows(contexto: &str, codigo: u32) -> String {
        if codigo == 0 {
            format!("{contexto} (error desconocido de Windows)")
        } else {
            let detalle = std::io::Error::from_raw_os_error(codigo as i32);
            format!("{contexto} (código {codigo}: {detalle})")
        }
    }

    /// Enumera las impresoras locales y las conexiones instaladas.
    fn impresoras_del_sistema() -> Result<Vec<String>, String> {
        const FLAGS: u32 = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        const NIVEL: u32 = 4;

        let mut necesitado: u32 = 0;
        let mut devueltas: u32 = 0;

        let primera = unsafe {
            EnumPrintersW(
                FLAGS,
                ptr::null(),
                NIVEL,
                ptr::null_mut(),
                0,
                &mut necesitado,
                &mut devueltas,
            )
        };
        if primera == 0 {
            let codigo = unsafe { GetLastError() };
            if codigo != ERROR_INSUFFICIENT_BUFFER {
                // Sin impresoras instaladas algunos Windows devuelven error 0
                // o ERROR_INVALID_NAME en lugar de una lista vacía.
                if necesitado == 0 {
                    return Ok(Vec::new());
                }
            }
            if necesitado == 0 {
                return Ok(Vec::new());
            }
        } else if necesitado == 0 || devueltas == 0 {
            return Ok(Vec::new());
        }

        let tamano_puntero = std::mem::size_of::<usize>();
        let mut buffer: Vec<usize> = vec![0; (necesitado as usize).div_ceil(tamano_puntero).max(1)];
        let mut capacidad = buffer.len() * tamano_puntero;
        let mut intentos = 0u8;

        loop {
            let ok = unsafe {
                EnumPrintersW(
                    FLAGS,
                    ptr::null(),
                    NIVEL,
                    buffer.as_mut_ptr() as *mut u8,
                    capacidad as u32,
                    &mut necesitado,
                    &mut devueltas,
                )
            };
            if ok != 0 {
                break;
            }
            let codigo = unsafe { GetLastError() };
            let requerido = necesitado as usize;
            if codigo == ERROR_INSUFFICIENT_BUFFER && requerido > capacidad && intentos < 3 {
                intentos += 1;
                buffer = vec![0; requerido.div_ceil(tamano_puntero).max(1)];
                capacidad = buffer.len() * tamano_puntero;
                continue;
            }
            return Err(mensaje_error_windows(
                "No se pudo consultar la lista de impresoras de Windows",
                codigo,
            ));
        }

        let maximo = capacidad / std::mem::size_of::<PRINTER_INFO_4W>();
        let total = (devueltas as usize).min(maximo);
        let mut nombres: Vec<String> = Vec::with_capacity(total);

        if total > 0 {
            // `buffer` es Vec<usize>, por lo que su alineación es válida para
            // las estructuras con punteros que devuelve EnumPrintersW.
            let infos = unsafe {
                std::slice::from_raw_parts(buffer.as_ptr() as *const PRINTER_INFO_4W, total)
            };
            for info in infos {
                let nombre = unsafe { cadena_desde_puntero(info.pPrinterName as *const u16) };
                if !nombre.is_empty() && !nombres.contains(&nombre) {
                    nombres.push(nombre);
                }
            }
        }

        Ok(nombres)
    }

    /// Nombre de la impresora predeterminada del usuario, si existe.
    fn impresora_predeterminada() -> Option<String> {
        let mut longitud: u32 = 0;
        unsafe {
            GetDefaultPrinterW(ptr::null_mut(), &mut longitud);
        }
        if longitud == 0 {
            return None;
        }
        let mut buffer: Vec<u16> = vec![0; longitud as usize];
        let ok = unsafe { GetDefaultPrinterW(buffer.as_mut_ptr(), &mut longitud) };
        if ok == 0 {
            return None;
        }
        let fin = buffer
            .iter()
            .position(|&caracter| caracter == 0)
            .unwrap_or(buffer.len());
        let nombre = String::from_utf16_lossy(&buffer[..fin]);
        if nombre.is_empty() {
            None
        } else {
            Some(nombre)
        }
    }

    pub fn listar_impresoras() -> ListaImpresoras {
        let predeterminada = impresora_predeterminada().unwrap_or_default();

        let nombres = match impresoras_del_sistema() {
            Ok(lista) => lista,
            Err(error) => {
                return ListaImpresoras {
                    impresoras: Vec::new(),
                    recomendada: String::new(),
                    predeterminada,
                    mensaje: format!("{error}. Comprueba que la cola de impresión de Windows esté activa."),
                };
            }
        };

        let impresoras: Vec<ImpresoraInfo> = nombres
            .into_iter()
            .map(|nombre| ImpresoraInfo {
                es_pl80e: es_nombre_pl80e(&nombre),
                predeterminada: !predeterminada.is_empty()
                    && nombre.eq_ignore_ascii_case(&predeterminada),
                nombre,
            })
            .collect();

        let recomendada = impresoras
            .iter()
            .find(|impresora| impresora.es_pl80e && impresora.predeterminada)
            .or_else(|| impresoras.iter().find(|impresora| impresora.es_pl80e))
            .or_else(|| impresoras.iter().find(|impresora| impresora.predeterminada))
            .or_else(|| impresoras.first())
            .map(|impresora| impresora.nombre.clone())
            .unwrap_or_default();

        let mensaje = if impresoras.is_empty() {
            SIN_IMPRESORAS.to_string()
        } else {
            match impresoras.iter().find(|impresora| impresora.nombre == recomendada) {
                Some(impresora) if impresora.es_pl80e => {
                    format!("PL80E detectada: {}", impresora.nombre)
                }
                _ => format!(
                    "Impresora seleccionada: {recomendada} (no se detectó ninguna PL80E)"
                ),
            }
        };

        ListaImpresoras {
            impresoras,
            recomendada,
            predeterminada,
            mensaje,
        }
    }

    /// Envía el trabajo TSPL en bruto (RAW) a la cola de la impresora indicada.
    fn imprimir_raw_tspl(
        nombre_impresora: &str,
        datos: &[u8],
    ) -> Result<ResultadoImpresion, String> {
        if datos.is_empty() {
            return Err("No se pudo imprimir: el trabajo TSPL está vacío.".to_string());
        }

        let nombre_wide = wide(nombre_impresora);
        let nombre_documento = wide("RecortePL80E · Etiqueta 100 × 150 mm");
        let tipo_datos = wide("RAW");

        unsafe {
            let mut handle: HANDLE = ptr::null_mut();
            let abierta = OpenPrinterW(nombre_wide.as_ptr(), &mut handle, ptr::null());
            if abierta == 0 || handle.is_null() {
                let codigo = GetLastError();
                return Err(mensaje_error_windows(
                    &format!("No se pudo abrir la impresora «{nombre_impresora}»"),
                    codigo,
                ));
            }

            let doc_info = DOC_INFO_1W {
                pDocName: nombre_documento.as_ptr() as *mut u16,
                pOutputFile: ptr::null_mut(),
                pDatatype: tipo_datos.as_ptr() as *mut u16,
            };

            let trabajo = StartDocPrinterW(handle, 1, &doc_info);
            if trabajo == 0 {
                let codigo = GetLastError();
                ClosePrinter(handle);
                return Err(mensaje_error_windows(
                    &format!(
                        "No se pudo iniciar el trabajo en la cola de «{nombre_impresora}»"
                    ),
                    codigo,
                ));
            }

            const TAMANO_LOTE: usize = 16 * 1024;
            let mut enviados: usize = 0;
            let mut error_escritura: Option<u32> = None;

            while enviados < datos.len() {
                let fin = (enviados + TAMANO_LOTE).min(datos.len());
                let lote = &datos[enviados..fin];
                let mut escritos: u32 = 0;
                let ok = WritePrinter(
                    handle,
                    lote.as_ptr() as *const std::ffi::c_void,
                    lote.len() as u32,
                    &mut escritos,
                );
                if ok == 0 {
                    error_escritura = Some(GetLastError());
                    break;
                }
                let escritos_usize = escritos as usize;
                if escritos_usize == 0 || escritos_usize > lote.len() {
                    error_escritura = Some(0);
                    break;
                }
                enviados += escritos_usize;
            }

            let fin_ok = EndDocPrinter(handle);
            let codigo_fin = if fin_ok == 0 { Some(GetLastError()) } else { None };
            ClosePrinter(handle);

            if let Some(codigo) = error_escritura {
                return Err(mensaje_error_windows(
                    &format!("No se pudieron enviar los datos a «{nombre_impresora}»"),
                    codigo,
                ));
            }
            if let Some(codigo) = codigo_fin {
                return Err(mensaje_error_windows(
                    &format!("La cola de «{nombre_impresora}» no confirmó el trabajo"),
                    codigo,
                ));
            }

            Ok(ResultadoImpresion {
                ok: true,
                mensaje: format!(
                    "Trabajo TSPL ({enviados} bytes, 100 × 150 mm) enviado a «{nombre_impresora}»."
                ),
                bytes_enviados: enviados,
            })
        }
    }

    /// Entrega un PDF al controlador de la impresora mediante el shell de
    /// Windows (verbo «printto»). El tamaño de papel depende de las
    /// preferencias de la impresora (100 × 150 mm, márgenes ninguno).
    fn imprimir_pdf_shell(
        nombre_impresora: &str,
        pdf: &[u8],
    ) -> Result<ResultadoImpresion, String> {
        use std::fs;
        use std::time::{Duration, SystemTime, UNIX_EPOCH};

        if pdf.is_empty() {
            return Err("No se pudo imprimir: el PDF está vacío.".to_string());
        }

        let marca = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duracion| duracion.as_millis())
            .unwrap_or(0);
        let ruta = std::env::temp_dir().join(format!(
            "recorte-pl80e-{}-{marca}.pdf",
            std::process::id()
        ));
        fs::write(&ruta, pdf).map_err(|error| {
            format!("No se pudo preparar el archivo temporal para imprimir: {error}")
        })?;

        let verbo = wide("printto");
        let archivo = wide(&ruta.to_string_lossy());
        let parametros = wide(&format!("\"{nombre_impresora}\""));

        let resultado = unsafe {
            ShellExecuteW(
                ptr::null_mut(),
                verbo.as_ptr(),
                archivo.as_ptr(),
                parametros.as_ptr(),
                ptr::null(),
                SW_HIDE,
            )
        };
        let codigo = resultado as isize;

        if codigo <= 32 {
            let _ = fs::remove_file(&ruta);
            let detalle = match codigo {
                0 => "sin controlador asociado para PDF o sin recursos".to_string(),
                2 => "archivo no encontrado".to_string(),
                3 => "ruta no encontrada".to_string(),
                5 => "acceso denegado".to_string(),
                31 => "no hay ninguna aplicación asociada a los PDFs".to_string(),
                otro => format!("código {otro}"),
            };
            return Err(format!(
                "No se pudo enviar el PDF a «{nombre_impresora}» mediante el controlador de Windows ({detalle}). Prueba el modo «Directo TSPL»."
            ));
        }

        // El shell lanza el controlador de forma asíncrona: se deja tiempo de
        // sobra antes de borrar el temporal para no borrarlo mientras se lee.
        let ruta_limpieza = ruta.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(180));
            let _ = fs::remove_file(&ruta_limpieza);
        });

        let kilobytes = (pdf.len() + 1023) / 1024;
        Ok(ResultadoImpresion {
            ok: true,
            mensaje: format!(
                "PDF ({kilobytes} KB) enviado a «{nombre_impresora}» mediante el controlador de Windows."
            ),
            bytes_enviados: pdf.len(),
        })
    }

    pub fn imprimir_directo_pl80e(
        pdf_bytes: &[u8],
        nombre_impresora: &str,
        modo_tspl: bool,
    ) -> Result<ResultadoImpresion, String> {
        let nombre = nombre_impresora.trim();
        if nombre.is_empty() {
            return Err("No se pudo imprimir: no se ha indicado ninguna impresora.".to_string());
        }
        if modo_tspl {
            imprimir_raw_tspl(nombre, pdf_bytes)
        } else {
            imprimir_pdf_shell(nombre, pdf_bytes)
        }
    }
}

#[cfg(windows)]
pub use windows_impl::{imprimir_directo_pl80e, listar_impresoras};

#[cfg(not(windows))]
pub fn listar_impresoras() -> ListaImpresoras {
    ListaImpresoras {
        impresoras: Vec::new(),
        recomendada: String::new(),
        predeterminada: String::new(),
        mensaje: "La impresión directa solo está disponible en Windows. Usa «Guardar PDF/ZIP» en este sistema.".to_string(),
    }
}

#[cfg(not(windows))]
pub fn imprimir_directo_pl80e(
    _pdf_bytes: &[u8],
    _nombre_impresora: &str,
    _modo_tspl: bool,
) -> Result<ResultadoImpresion, String> {
    Err("La impresión directa solo está disponible en Windows. Usa «Guardar PDF/ZIP» en este sistema.".to_string())
}

#[cfg(test)]
mod tests {
    use super::es_nombre_pl80e;

    #[test]
    fn detecta_nombres_pl80e() {
        assert!(es_nombre_pl80e("PL80E"));
        assert!(es_nombre_pl80e("PL80E (1)"));
        assert!(es_nombre_pl80e("HPRT PL-80E"));
        assert!(!es_nombre_pl80e("Microsoft Print to PDF"));
    }
}
