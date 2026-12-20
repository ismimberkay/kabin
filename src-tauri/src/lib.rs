pub mod commands;
pub mod docx_reader;
pub mod models;
pub mod storage;
pub mod tts;
pub mod updater;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tts::init_tls();

    tauri::Builder::default()
        .manage(tts::provider::ProviderRegistry::with_defaults())
        .manage(reqwest::Client::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::read_source_file,
            commands::list_tts_providers,
            commands::prepare_tts,
            commands::preview_voice,
            commands::read_binary_file,
            commands::get_cache_stats,
            commands::clear_tts_cache,
            commands::save_session,
            commands::update_session_mix,
            commands::save_session_mix_settings,
            commands::save_session_mp3,
            commands::list_sessions,
            commands::trash_session,
            commands::check_for_updates,
            commands::get_settings,
            commands::save_settings,
            commands::set_gemini_api_key,
            commands::clear_gemini_api_key,
            commands::open_path_in_explorer,
            commands::get_daily_usage,
            commands::polish_speech_text,
            commands::generate_speech_title,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kabin application");
}
