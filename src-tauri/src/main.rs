// Evita que se abra una consola adicional junto a la ventana en compilaciones release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    recorte_pl80e_lib::run()
}
