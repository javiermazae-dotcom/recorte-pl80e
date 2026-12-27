// Evita abrir una consola al ejecutar el instalador o el desinstalador.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod instalacion;

use instalacion::{DatosIniciales, Progreso, ResultadoInstalacion};
use tauri::Emitter;

/// Datos que la interfaz necesita al arrancar: versión de la app, si estamos
/// en modo desinstalación y las rutas de instalación detectadas.
#[tauri::command]
fn datos_iniciales() -> Result<DatosIniciales, String> {
    instalacion::datos_iniciales()
}

/// Instala o actualiza RecortePL80E en la carpeta indicada. El trabajo pesado
/// (copiar archivos, accesos directos y registro) se ejecuta fuera del hilo de
/// la interfaz y emite el evento `progreso-instalador`.
#[tauri::command]
async fn instalar_app(
    app: tauri::AppHandle,
    carpeta: String,
    acceso_escritorio: bool,
    iniciar_al_final: bool,
) -> Result<ResultadoInstalacion, String> {
    tauri::async_runtime::spawn_blocking(move || {
        instalacion::instalar(
            &carpeta,
            acceso_escritorio,
            iniciar_al_final,
            |progreso| {
                let _ = app.emit("progreso-instalador", progreso);
            },
        )
    })
    .await
    .map_err(|error| format!("No se pudo completar la instalación: {error}"))?
}

/// Desinstala RecortePL80E: elimina accesos directos, registro de Windows y
/// archivos de la aplicación. El desinstalador programa su propia limpieza
/// final para cuando se cierre esta ventana.
#[tauri::command]
async fn desinstalar_app(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        instalacion::desinstalar(|progreso: Progreso| {
            let _ = app.emit("progreso-instalador", progreso);
        })
    })
    .await
    .map_err(|error| format!("No se pudo completar la desinstalación: {error}"))?
}

/// Abre la aplicación recién instalada desde la pantalla final.
#[tauri::command]
fn abrir_app(carpeta: String) -> Result<(), String> {
    instalacion::lanzar_app(&carpeta)
}

#[tauri::command]
fn cerrar_ventana(ventana: tauri::WebviewWindow) -> Result<(), String> {
    ventana.close().map_err(|error| error.to_string())
}

#[tauri::command]
fn minimizar_ventana(ventana: tauri::WebviewWindow) -> Result<(), String> {
    ventana.minimize().map_err(|error| error.to_string())
}

fn main() {
    // Desinstalación silenciosa (QuietUninstallString de Windows): se ejecuta
    // sin interfaz y devuelve código de salida 0 o 1.
    if instalacion::es_desinstalacion_silenciosa() {
        let codigo = match instalacion::desinstalar_silencioso() {
            Ok(()) => 0,
            Err(_) => 1,
        };
        std::process::exit(codigo);
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            datos_iniciales,
            instalar_app,
            desinstalar_app,
            abrir_app,
            cerrar_ventana,
            minimizar_ventana
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar el instalador de RecortePL80E");
}
