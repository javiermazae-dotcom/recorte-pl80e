//! Lógica de instalación y desinstalación del instalador personalizado.
//!
//! Todo se hace por usuario (sin administrador): copia la app incrustada en el
//! propio instalador a `%LOCALAPPDATA%\RecortePL80E` (o la carpeta elegida),
//! crea accesos directos `.lnk` en Inicio y Escritorio, registra la entrada de
//! *Aplicaciones instaladas* en HKCU y guarda una copia del instalador como
//! `uninstall.exe` para poder desinstalar después con la misma interfaz.

use serde::Serialize;
use std::ffi::OsStr;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const NOMBRE_EJECUTABLE: &str = "RecortePL80E.exe";
const NOMBRE_DESINSTALADOR: &str = "uninstall.exe";
const CLAVE_DESINSTALAR: &str =
    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\RecortePL80E";
const CLAVE_EMPRESA: &str = r"HKCU\Software\Javier Maza\RecortePL80E";
const CARPETA_APP: &str = "RecortePL80E";
const URL_PROYECTO: &str = "https://github.com/javiermazae-dotcom/recorte-pl80e";

// El ejecutable real de la app se incrusta al compilar el instalador. El flujo
// de compilación (local y GitHub Actions) genera primero RecortePL80E.exe.
const APP_EJECUTABLE: &[u8] = include_bytes!("../../src-tauri/target/release/RecortePL80E.exe");
// La versión mostrada y registrada en Windows se lee de la app empaquetada.
const APP_CONFIG: &str = include_str!("../../src-tauri/tauri.conf.json");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progreso {
    pub porcentaje: u8,
    pub mensaje: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatosIniciales {
    pub version: String,
    pub modo_desinstalacion: bool,
    pub carpeta_por_defecto: String,
    pub carpeta_actual: Option<String>,
    pub ya_instalada: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultadoInstalacion {
    pub carpeta: String,
    pub iniciada: bool,
    pub mensaje: Option<String>,
}

fn comando_oculto(programa: impl AsRef<OsStr>) -> Command {
    let mut comando = Command::new(programa);
    #[cfg(windows)]
    {
        comando.creation_flags(CREATE_NO_WINDOW);
    }
    comando
}

pub fn version_app() -> String {
    static VERSION: OnceLock<String> = OnceLock::new();
    VERSION
        .get_or_init(|| {
            serde_json::from_str::<serde_json::Value>(APP_CONFIG)
                .ok()
                .and_then(|config| {
                    config
                        .get("version")
                        .and_then(|valor| valor.as_str())
                        .map(str::to_owned)
                })
                .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_owned())
        })
        .clone()
}

fn variable_entorno(nombre: &str) -> Result<PathBuf, String> {
    std::env::var_os(nombre)
        .filter(|valor| !valor.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| format!("No se encontró la variable de entorno {nombre}."))
}

fn carpeta_por_defecto() -> Result<PathBuf, String> {
    Ok(variable_entorno("LOCALAPPDATA")?.join(CARPETA_APP))
}

/// `--uninstall` o ejecutable llamado `uninstall.exe` abren el modo desinstalar.
pub fn solicita_desinstalacion() -> bool {
    let por_argumento = std::env::args()
        .skip(1)
        .any(|arg| arg.eq_ignore_ascii_case("--uninstall"));
    let por_nombre = std::env::current_exe()
        .ok()
        .and_then(|ruta| {
            ruta.file_stem()
                .map(|nombre| nombre.to_string_lossy().eq_ignore_ascii_case("uninstall"))
        })
        .unwrap_or(false);
    por_argumento || por_nombre
}

pub fn es_desinstalacion_silenciosa() -> bool {
    solicita_desinstalacion()
        && std::env::args().skip(1).any(|arg| {
            arg.eq_ignore_ascii_case("--silent") || arg.eq_ignore_ascii_case("/S")
        })
}

fn leer_ubicacion_instalada() -> Option<PathBuf> {
    let mut comando = comando_oculto("reg.exe");
    comando.args(["query", CLAVE_DESINSTALAR, "/v", "InstallLocation"]);
    let salida = comando.output().ok()?;
    if !salida.status.success() {
        return None;
    }
    let texto = String::from_utf8_lossy(&salida.stdout);
    for linea in texto.lines() {
        if let Some(indice) = linea.find("REG_SZ") {
            let valor = linea[indice + "REG_SZ".len()..]
                .trim()
                .trim_matches('"')
                .trim();
            if !valor.is_empty() {
                return Some(PathBuf::from(valor));
            }
        }
    }
    None
}

fn carpeta_instalada() -> Result<PathBuf, String> {
    let actual = std::env::current_exe()
        .map_err(|error| format!("No se pudo localizar el ejecutable actual: {error}"))?;

    // Cuando se ejecuta `uninstall.exe --uninstall` desde la carpeta instalada,
    // esa carpeta es la ubicación de instalación.
    let es_desinstalador = actual
        .file_name()
        .map(|nombre| {
            nombre
                .to_string_lossy()
                .eq_ignore_ascii_case(NOMBRE_DESINSTALADOR)
        })
        .unwrap_or(false);
    if es_desinstalador {
        if let Some(carpeta) = actual.parent() {
            return Ok(carpeta.to_path_buf());
        }
    }

    if let Some(registrada) = leer_ubicacion_instalada() {
        return Ok(registrada);
    }

    carpeta_por_defecto()
}

pub fn datos_iniciales() -> Result<DatosIniciales, String> {
    let modo_desinstalacion = solicita_desinstalacion();
    let por_defecto = carpeta_por_defecto()?;

    let (carpeta_actual, ya_instalada) = if modo_desinstalacion {
        let detectada = carpeta_instalada().ok().filter(|carpeta| {
            carpeta.is_dir()
                && (carpeta.join(NOMBRE_EJECUTABLE).exists()
                    || carpeta.join(NOMBRE_DESINSTALADOR).exists())
        });
        let instalada = detectada.is_some();
        (detectada, instalada)
    } else {
        let existente = leer_ubicacion_instalada()
            .filter(|carpeta| carpeta.join(NOMBRE_EJECUTABLE).is_file())
            .or_else(|| {
                let exe_por_defecto = por_defecto.join(NOMBRE_EJECUTABLE);
                exe_por_defecto.is_file().then(|| por_defecto.clone())
            });
        let instalada = existente.is_some();
        (existente, instalada)
    };

    Ok(DatosIniciales {
        version: version_app(),
        modo_desinstalacion,
        carpeta_por_defecto: por_defecto.to_string_lossy().into_owned(),
        carpeta_actual: carpeta_actual.map(|ruta| ruta.to_string_lossy().into_owned()),
        ya_instalada,
    })
}

fn validar_carpeta(ruta: &str) -> Result<PathBuf, String> {
    let texto = ruta.trim();
    if texto.is_empty() {
        return Err("Elige una carpeta de instalación.".to_string());
    }
    let ruta = PathBuf::from(texto);
    if !ruta.is_absolute() {
        return Err("La carpeta de instalación debe ser una ruta absoluta.".to_string());
    }
    if ruta.file_name().is_none() {
        return Err("Elige una carpeta válida, no la raíz de la unidad.".to_string());
    }
    Ok(ruta)
}

fn ruta_temporal(ruta: &Path) -> PathBuf {
    let mut nombre = ruta
        .file_name()
        .map(|nombre| nombre.to_os_string())
        .unwrap_or_default();
    nombre.push(".recorte-tmp");
    ruta.with_file_name(nombre)
}

fn escribir_archivo(ruta: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temporal = ruta_temporal(ruta);
    if temporal.exists() {
        let _ = fs::remove_file(&temporal);
    }
    {
        let mut archivo = fs::File::create(&temporal)?;
        archivo.write_all(bytes)?;
        archivo.sync_all()?;
    }
    match fs::rename(&temporal, ruta) {
        Ok(()) => Ok(()),
        Err(primer_error) => {
            if ruta.exists() {
                let _ = fs::remove_file(ruta);
                if fs::rename(&temporal, ruta).is_ok() {
                    return Ok(());
                }
            }
            let _ = fs::remove_file(&temporal);
            Err(primer_error)
        }
    }
}

fn mismo_archivo(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

fn esta_dentro_de(archivo: &Path, carpeta: &Path) -> bool {
    let padre = archivo.parent().unwrap_or_else(|| Path::new(""));
    match (fs::canonicalize(padre), fs::canonicalize(carpeta)) {
        (Ok(a), Ok(b)) => a == b,
        _ => padre
            .to_string_lossy()
            .eq_ignore_ascii_case(&carpeta.to_string_lossy()),
    }
}

fn aplicacion_en_ejecucion() -> bool {
    let mut comando = comando_oculto("tasklist.exe");
    comando.args(["/FI", "IMAGENAME eq RecortePL80E.exe", "/NH"]);
    match comando.output() {
        Ok(salida) => String::from_utf8_lossy(&salida.stdout)
            .to_ascii_lowercase()
            .contains("recortepl80e.exe"),
        Err(_) => false,
    }
}

fn ps_quote(valor: &str) -> String {
    format!("'{}'", valor.replace('\'', "''"))
}

fn ejecutar_powershell(script: &str) -> Result<String, String> {
    let mut comando = comando_oculto("powershell.exe");
    comando
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ])
        .stdin(Stdio::null());
    let salida = comando
        .output()
        .map_err(|error| format!("No se pudo ejecutar PowerShell: {error}"))?;
    if salida.status.success() {
        Ok(String::from_utf8_lossy(&salida.stdout).trim().to_string())
    } else {
        let error = String::from_utf8_lossy(&salida.stderr).trim().to_string();
        let estandar = String::from_utf8_lossy(&salida.stdout).trim().to_string();
        let detalle = if error.is_empty() { estandar } else { error };
        Err(format!("Windows devolvió un error: {detalle}"))
    }
}

fn crear_accesos_directos(exe: &Path, acceso_escritorio: bool) -> Result<(), String> {
    let exe_texto = exe.to_string_lossy();
    let directorio = exe
        .parent()
        .map(|ruta| ruta.to_string_lossy().into_owned())
        .unwrap_or_default();
    let icono = format!("{exe_texto},0");
    let descripcion = "Recorta etiquetas de Vinted e imprime en PL80E";

    let mut script = format!(
        r#"$ErrorActionPreference = 'Stop'
$ws = New-Object -ComObject WScript.Shell
function Nuevo-Acceso([string]$ruta, [string]$destino, [string]$directorio, [string]$icono, [string]$descripcion) {{
  $carpeta = Split-Path -Parent $ruta
  if ($carpeta) {{ New-Item -ItemType Directory -Force -Path $carpeta | Out-Null }}
  $acceso = $ws.CreateShortcut($ruta)
  $acceso.TargetPath = $destino
  $acceso.WorkingDirectory = $directorio
  $acceso.IconLocation = $icono
  $acceso.Description = $descripcion
  $acceso.Save()
}}
$programas = [Environment]::GetFolderPath('Programs')
# Limpia el acceso directo suelto que creaban instaladores anteriores.
$accesoAntiguo = Join-Path $programas 'RecortePL80E.lnk'
if (Test-Path -LiteralPath $accesoAntiguo) {{ Remove-Item -LiteralPath $accesoAntiguo -Force }}
$carpetaInicio = Join-Path $programas 'RecortePL80E'
Nuevo-Acceso (Join-Path $carpetaInicio 'RecortePL80E.lnk') {exe} {directorio} {icono} {descripcion}
"#,
        exe = ps_quote(&exe_texto),
        directorio = ps_quote(&directorio),
        icono = ps_quote(&icono),
        descripcion = ps_quote(descripcion),
    );

    if acceso_escritorio {
        script.push_str(&format!(
            "$escritorio = [Environment]::GetFolderPath('Desktop')\nNuevo-Acceso (Join-Path $escritorio 'RecortePL80E.lnk') {exe} {directorio} {icono} {descripcion}\n",
            exe = ps_quote(&exe_texto),
            directorio = ps_quote(&directorio),
            icono = ps_quote(&icono),
            descripcion = ps_quote(descripcion),
        ));
    } else {
        script.push_str(
            "$escritorio = [Environment]::GetFolderPath('Desktop')\n$accesoEscritorio = Join-Path $escritorio 'RecortePL80E.lnk'\nif (Test-Path -LiteralPath $accesoEscritorio) { Remove-Item -LiteralPath $accesoEscritorio -Force }\n",
        );
    }

    ejecutar_powershell(&script).map(|_| ())
}

fn eliminar_accesos_directos() -> Result<(), String> {
    let script = r#"$ErrorActionPreference = 'Stop'
$programas = [Environment]::GetFolderPath('Programs')
$carpetaInicio = Join-Path $programas 'RecortePL80E'
if (Test-Path -LiteralPath $carpetaInicio) { Remove-Item -LiteralPath $carpetaInicio -Recurse -Force }
$accesoProgramas = Join-Path $programas 'RecortePL80E.lnk'
if (Test-Path -LiteralPath $accesoProgramas) { Remove-Item -LiteralPath $accesoProgramas -Force }
$escritorio = [Environment]::GetFolderPath('Desktop')
$accesoEscritorio = Join-Path $escritorio 'RecortePL80E.lnk'
if (Test-Path -LiteralPath $accesoEscritorio) { Remove-Item -LiteralPath $accesoEscritorio -Force }
"#;
    ejecutar_powershell(script).map(|_| ())
}

fn reg(argumentos: &[&str]) -> Result<(), String> {
    let mut comando = comando_oculto("reg.exe");
    comando.args(argumentos).stdin(Stdio::null());
    let salida = comando
        .output()
        .map_err(|error| format!("No se pudo ejecutar reg.exe: {error}"))?;
    if salida.status.success() {
        Ok(())
    } else {
        let error = String::from_utf8_lossy(&salida.stderr).trim().to_string();
        let estandar = String::from_utf8_lossy(&salida.stdout).trim().to_string();
        let detalle = if error.is_empty() { estandar } else { error };
        Err(format!(
            "No se pudo escribir en el registro de Windows: {detalle}"
        ))
    }
}

fn reg_sz(clave: &str, nombre: &str, valor: &str) -> Result<(), String> {
    reg(&["add", clave, "/v", nombre, "/t", "REG_SZ", "/d", valor, "/f"])
}

fn reg_sz_predeterminado(clave: &str, valor: &str) -> Result<(), String> {
    reg(&["add", clave, "/ve", "/t", "REG_SZ", "/d", valor, "/f"])
}

fn reg_dword(clave: &str, nombre: &str, valor: u32) -> Result<(), String> {
    reg(&[
        "add",
        clave,
        "/v",
        nombre,
        "/t",
        "REG_DWORD",
        "/d",
        &valor.to_string(),
        "/f",
    ])
}

fn fecha_hoy() -> String {
    ejecutar_powershell("(Get-Date).ToString('yyyyMMdd')")
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn registrar_instalacion(carpeta: &Path) -> Result<(), String> {
    let exe = carpeta.join(NOMBRE_EJECUTABLE);
    let desinstalador = carpeta.join(NOMBRE_DESINSTALADOR);
    let tamano = fs::metadata(&exe).map(|meta| meta.len()).unwrap_or(0)
        + fs::metadata(&desinstalador)
            .map(|meta| meta.len())
            .unwrap_or(0);
    let tamano_kb = (tamano / 1024).max(1) as u32;
    let version = version_app();
    let carpeta_texto = carpeta.to_string_lossy();

    reg_sz(CLAVE_DESINSTALAR, "DisplayName", "RecortePL80E")?;
    reg_sz(CLAVE_DESINSTALAR, "DisplayVersion", &version)?;
    reg_sz(CLAVE_DESINSTALAR, "Publisher", "Javier Maza")?;
    reg_sz(CLAVE_DESINSTALAR, "DisplayIcon", &format!("\"{},0\"", exe.display()))?;
    reg_sz(
        CLAVE_DESINSTALAR,
        "InstallLocation",
        &format!("\"{carpeta_texto}\""),
    )?;
    reg_sz(
        CLAVE_DESINSTALAR,
        "UninstallString",
        &format!("\"{}\" --uninstall", desinstalador.display()),
    )?;
    reg_sz(
        CLAVE_DESINSTALAR,
        "QuietUninstallString",
        &format!("\"{}\" --uninstall --silent", desinstalador.display()),
    )?;
    reg_sz(CLAVE_DESINSTALAR, "URLInfoAbout", URL_PROYECTO)?;
    reg_sz(CLAVE_DESINSTALAR, "HelpLink", URL_PROYECTO)?;
    reg_dword(CLAVE_DESINSTALAR, "NoModify", 1)?;
    reg_dword(CLAVE_DESINSTALAR, "NoRepair", 1)?;
    reg_dword(CLAVE_DESINSTALAR, "EstimatedSize", tamano_kb)?;
    reg_sz(
        CLAVE_DESINSTALAR,
        "MainBinaryName",
        NOMBRE_EJECUTABLE,
    )?;

    let fecha = fecha_hoy();
    if !fecha.is_empty() {
        let _ = reg_sz(CLAVE_DESINSTALAR, "InstallDate", &fecha);
    }

    // Misma clave de fabricante que usaba el instalador NSIS de Tauri.
    let _ = reg_sz_predeterminado(CLAVE_EMPRESA, &carpeta_texto);

    Ok(())
}

fn borrar_registro() {
    let _ = reg(&["delete", CLAVE_DESINSTALAR, "/f"]);
    let _ = reg(&["delete", CLAVE_EMPRESA, "/f"]);
}

pub fn lanzar_app(carpeta: &str) -> Result<(), String> {
    let carpeta = PathBuf::from(carpeta);
    let exe = carpeta.join(NOMBRE_EJECUTABLE);
    if !exe.is_file() {
        return Err(format!(
            "No se encontró {NOMBRE_EJECUTABLE} en la carpeta de instalación."
        ));
    }
    let mut comando = Command::new(&exe);
    comando
        .current_dir(&carpeta)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    comando
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("No se pudo abrir RecortePL80E: {error}"))
}

fn limpiar_temporales(carpeta: &Path) {
    let _ = fs::remove_file(ruta_temporal(&carpeta.join(NOMBRE_EJECUTABLE)));
    let _ = fs::remove_file(ruta_temporal(&carpeta.join(NOMBRE_DESINSTALADOR)));
}

fn programar_limpieza_final(carpeta: &Path, actual: &Path) -> Result<(), String> {
    let exe = carpeta.join(NOMBRE_EJECUTABLE);
    let desinstalador = carpeta.join(NOMBRE_DESINSTALADOR);
    let temporal_exe = ruta_temporal(&exe);
    let temporal_desinstalador = ruta_temporal(&desinstalador);
    let pid = std::process::id();

    // Este PowerShell queda esperando a que se cierre la ventana del
    // desinstalador (fin del proceso actual) y entonces borra el propio
    // uninstall.exe y la carpeta, solo si queda vacía tras quitar los archivos
    // conocidos de la app. Nunca borra archivos ajenos.
    let script = format!(
        r#"$proceso = Get-Process -Id {pid} -ErrorAction SilentlyContinue
if ($proceso) {{ $proceso.WaitForExit() }}
Start-Sleep -Milliseconds 350
Remove-Item -LiteralPath {actual} -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath {exe} -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath {desinstalador} -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath {temporal_exe} -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath {temporal_desinstalador} -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath {carpeta} -Force -ErrorAction SilentlyContinue
"#,
        pid = pid,
        actual = ps_quote(&actual.to_string_lossy()),
        exe = ps_quote(&exe.to_string_lossy()),
        desinstalador = ps_quote(&desinstalador.to_string_lossy()),
        temporal_exe = ps_quote(&temporal_exe.to_string_lossy()),
        temporal_desinstalador = ps_quote(&temporal_desinstalador.to_string_lossy()),
        carpeta = ps_quote(&carpeta.to_string_lossy()),
    );

    let mut comando = comando_oculto("powershell.exe");
    comando
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &script,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    comando
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("No se pudo preparar la limpieza final: {error}"))
}

pub fn instalar(
    carpeta_solicitada: &str,
    acceso_escritorio: bool,
    iniciar_al_final: bool,
    progreso: impl Fn(Progreso),
) -> Result<ResultadoInstalacion, String> {
    let paso = |porcentaje: u8, mensaje: &str| {
        progreso(Progreso {
            porcentaje,
            mensaje: mensaje.to_string(),
        });
    };

    paso(5, "Comprobando el sistema…");
    if aplicacion_en_ejecucion() {
        return Err(
            "RecortePL80E está abierto. Ciérralo antes de instalar o actualizar.".to_string(),
        );
    }

    let carpeta = validar_carpeta(carpeta_solicitada)?;
    paso(15, "Preparando la carpeta de instalación…");
    fs::create_dir_all(&carpeta)
        .map_err(|error| format!("No se pudo crear la carpeta {}: {error}", carpeta.display()))?;

    paso(30, "Copiando RecortePL80E…");
    let exe_destino = carpeta.join(NOMBRE_EJECUTABLE);
    escribir_archivo(&exe_destino, APP_EJECUTABLE).map_err(|error| {
        format!(
            "No se pudo copiar {NOMBRE_EJECUTABLE}: {error}. Comprueba que la aplicación esté cerrada y que tengas permisos de escritura en la carpeta."
        )
    })?;

    paso(55, "Preparando el desinstalador…");
    let actual = std::env::current_exe()
        .map_err(|error| format!("No se pudo localizar el instalador: {error}"))?;
    let ruta_desinstalador = carpeta.join(NOMBRE_DESINSTALADOR);
    if !mismo_archivo(&actual, &ruta_desinstalador) {
        let bytes_instalador = fs::read(&actual).map_err(|error| {
            format!("No se pudo leer el instalador para crear el desinstalador: {error}")
        })?;
        escribir_archivo(&ruta_desinstalador, &bytes_instalador)
            .map_err(|error| format!("No se pudo crear {NOMBRE_DESINSTALADOR}: {error}"))?;
    }

    paso(70, "Creando accesos directos…");
    crear_accesos_directos(&exe_destino, acceso_escritorio)?;

    paso(84, "Registrando la aplicación en Windows…");
    registrar_instalacion(&carpeta)?;

    if !exe_destino.is_file() {
        return Err("La copia de RecortePL80E.exe no se completó correctamente.".to_string());
    }

    let mut iniciada = false;
    let mut mensaje = None;
    if iniciar_al_final {
        paso(95, "Iniciando RecortePL80E…");
        match lanzar_app(&carpeta.to_string_lossy()) {
            Ok(()) => iniciada = true,
            Err(error) => mensaje = Some(error),
        }
    } else {
        paso(95, "Terminando la instalación…");
    }

    paso(100, "Instalación completada");
    Ok(ResultadoInstalacion {
        carpeta: carpeta.to_string_lossy().into_owned(),
        iniciada,
        mensaje,
    })
}

pub fn desinstalar(progreso: impl Fn(Progreso)) -> Result<(), String> {
    let paso = |porcentaje: u8, mensaje: &str| {
        progreso(Progreso {
            porcentaje,
            mensaje: mensaje.to_string(),
        });
    };

    paso(8, "Comprobando la instalación…");
    if aplicacion_en_ejecucion() {
        return Err(
            "RecortePL80E está abierto. Ciérralo antes de desinstalar.".to_string(),
        );
    }

    let carpeta = carpeta_instalada()?;
    let actual = std::env::current_exe()
        .map_err(|error| format!("No se pudo localizar el desinstalador: {error}"))?;

    paso(25, "Eliminando accesos directos…");
    eliminar_accesos_directos()?;

    paso(45, "Limpiando el registro de Windows…");
    borrar_registro();

    paso(68, "Eliminando archivos de la aplicación…");
    let exe = carpeta.join(NOMBRE_EJECUTABLE);
    if exe.exists() {
        fs::remove_file(&exe).map_err(|error| {
            format!(
                "No se pudo eliminar {NOMBRE_EJECUTABLE}: {error}. Comprueba que la aplicación esté cerrada e inténtalo de nuevo."
            )
        })?;
    }

    if esta_dentro_de(&actual, &carpeta) {
        paso(88, "Programando la limpieza final…");
        programar_limpieza_final(&carpeta, &actual)?;
    } else {
        // El desinstalador se lanzó desde otra carpeta (por ejemplo, una copia
        // del instalador original): se limpian los archivos conocidos y, si la
        // carpeta queda vacía, se elimina.
        let copia = carpeta.join(NOMBRE_DESINSTALADOR);
        if copia.is_file() {
            let _ = fs::remove_file(&copia);
        }
        limpiar_temporales(&carpeta);
        let _ = fs::remove_dir(&carpeta);
    }

    paso(100, "Desinstalación completada");
    Ok(())
}

pub fn desinstalar_silencioso() -> Result<(), String> {
    desinstalar(|_| {})
}
