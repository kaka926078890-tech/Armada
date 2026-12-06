mod attach;
mod cursor;
mod desktop_join;
mod discovery;
mod hub;
mod ime_shift;
mod run_alert;
mod titlebar;

use hub::HubState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .manage(HubState::default())
        .setup(|app| {
            run_alert::initialize(app.handle().clone());
            ime_shift::install();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            hub::create_fleet,
            hub::ensure_owned_hub,
            hub::hub_port_open,
            hub::join_fleet,
            desktop_join::start_desktop_join,
            desktop_join::restore_desktop_join,
            desktop_join::stop_desktop_join,
            hub::quit_owned_hub,
            hub::start_fleet_browse,
            hub::stop_fleet_browse,
            attach::local_attach,
            cursor::cdp_status,
            cursor::open_workspace,
            cursor::pick_workspace,
            run_alert::show_run_alert,
            run_alert::raise_main_window,
            titlebar::hub_ui_theme,
            titlebar::hub_ui_zoom,
            titlebar::set_titlebar_theme
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application");

    app.run(|app_handle, event| {
        if matches!(
            event,
            tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }
        ) {
            hub::quit_owned_inner(&app_handle.state::<HubState>());
            desktop_join::stop_loopback_process();
        }
    });
}
