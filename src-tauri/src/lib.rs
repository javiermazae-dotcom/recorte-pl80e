mod printing;

use printing::{ListaImpresoras, ResultadoImpresion};

/// Enumera las impresoras instaladas en Windows y marca la PL80E detectada y
/// la impresora predeterminada. En otros sistemas devuelve una lista vacía con
/// un mensaje explicativo.
#[tauri::command]
fn listar_impresoras() -> ListaImpresoras {
    printing::listar_impresoras()
}

/// Envía un trabajo directamente a una cola de impresión de Windows.
///
/// - `modo_tspl = true`: `pdf_bytes` contiene el trabajo TSPL en bruto (RAW),
///   que se envía a la cola con `WritePrinter`.
/// - `modo_tspl = false`: `pdf_bytes` contiene un PDF que se entrega al
///   controlador de Windows mediante el verbo «printto».
#[tauri::command]
async fn imprimir_directo_pl80e(
    pdf_bytes: Vec<u8>,
    nombre_impresora: String,
    modo_tspl: bool,
) -> Result<ResultadoImpresion, String> {
    // La impresión puede bloquear brevemente al spooler: se ejecuta fuera del
    // hilo principal para no congelar la interfaz.
    tauri::async_runtime::spawn_blocking(move || {
        printing::imprimir_directo_pl80e(&pdf_bytes, &nombre_impresora, modo_tspl)
    })
    .await
    .map_err(|error| format!("No se pudo completar la impresión: {error}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            listar_impresoras,
            imprimir_directo_pl80e
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar RecortePL80E");
}
