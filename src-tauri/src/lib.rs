pub mod commands;
pub mod docx_reader;
pub mod models;
pub mod storage;
pub mod tts;
pub mod updater;

use std::time::Duration;
use tauri::Manager;

pub fn window_title_for_language(lang: &str) -> &'static str {
    if lang == "en" {
        "Kabin — Simultaneous Interpreting Studio"
    } else {
        "Kabin — Simültane Çeviri Stüdyosu"
    }
}

fn matches_origin_prefix(uri: &str, origin: &str) -> bool {
    let Some(prefix) = uri.get(..origin.len()) else {
        return false;
    };
    if !prefix.eq_ignore_ascii_case(origin) {
        return false;
    }
    matches!(
        uri.as_bytes().get(origin.len()),
        None | Some(b'/' | b'?' | b'#')
    )
}

fn is_trusted_app_origin(uri: &str) -> bool {
    let trimmed = uri.trim();
    if matches_origin_prefix(trimmed, "tauri://localhost")
        || matches_origin_prefix(trimmed, "http://tauri.localhost")
        || matches_origin_prefix(trimmed, "https://tauri.localhost")
    {
        return true;
    }
    #[cfg(debug_assertions)]
    if matches_origin_prefix(trimmed, "http://localhost:1420")
        || matches_origin_prefix(trimmed, "http://127.0.0.1:1420")
    {
        return true;
    }
    false
}

#[cfg(target_os = "linux")]
fn configure_linux_webview_media(app: &tauri::App) {
    use webkit2gtk::glib::prelude::Cast;
    use webkit2gtk::{
        PermissionRequestExt, SettingsExt, UserMediaPermissionRequest,
        UserMediaPermissionRequestExt, WebViewExt,
    };

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.with_webview(|webview| {
            let wv = webview.inner();
            if let Some(settings) = WebViewExt::settings(&wv) {
                settings.set_enable_media_stream(true);
            }
            wv.connect_permission_request(|webview, request| {
                let trusted = WebViewExt::uri(webview)
                    .map(|u| is_trusted_app_origin(u.as_str()))
                    .unwrap_or(false);
                if trusted {
                    if let Some(media_req) = request.downcast_ref::<UserMediaPermissionRequest>() {
                        if media_req.is_for_audio_device() && !media_req.is_for_video_device() {
                            request.allow();
                            return true;
                        }
                    }
                }
                request.deny();
                true
            });
        });
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tts::init_tls();

    let http_client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(120))
        .build()
        .expect("failed to build HTTP client");

    let authorized_paths = commands::AuthorizedPaths::new();
    let nav_guard_plugin = tauri::plugin::Builder::<tauri::Wry>::new("kabin-nav-guard")
        .on_navigation(|_webview, url| is_trusted_app_origin(url.as_str()))
        .build();

    tauri::Builder::default()
        .manage(tts::provider::ProviderRegistry::with_defaults())
        .manage(http_client)
        .manage(authorized_paths)
        .plugin(nav_guard_plugin)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let mut ui_language = models::DEFAULT_UI_LANGUAGE.to_string();
            if let Ok(config_dir) = app.path().app_data_dir() {
                let app_settings = storage::settings::load_settings_without_secret(&config_dir);
                ui_language = app_settings.ui_language.clone();
                if let Some(ref output_dir) = app_settings.output_dir {
                    if let Ok(validated) = storage::settings::validate_output_dir(output_dir) {
                        let authorized = app.state::<commands::AuthorizedPaths>();
                        authorized.authorize_dir(validated);
                    }
                }
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_title(window_title_for_language(&ui_language));
            }
            #[cfg(target_os = "linux")]
            configure_linux_webview_media(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::pick_source_file,
            commands::pick_external_audio_file,
            commands::pick_output_directory,
            commands::read_source_file,
            commands::list_tts_providers,
            commands::prepare_tts,
            commands::preview_voice,
            commands::read_binary_file,
            commands::read_external_audio_file,
            commands::get_cache_stats,
            commands::clear_tts_cache,
            commands::save_session,
            commands::update_session_mix,
            commands::save_session_mix_settings,
            commands::save_session_mp3,
            commands::list_sessions,
            commands::trash_session,
            commands::trash_all_sessions,
            commands::check_for_updates,
            commands::get_settings,
            commands::save_settings,
            commands::set_gemini_api_key,
            commands::clear_gemini_api_key,
            commands::open_path_in_explorer,
            commands::open_external_url,
            commands::get_daily_usage,
            commands::polish_speech_text,
            commands::generate_speech_title,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kabin application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trusted_app_origin_allows_only_expected_local_origins() {
        for ok in [
            "tauri://localhost",
            "tauri://localhost/",
            "TAURI://LOCALHOST/index.html?tab=studio#top",
            "http://tauri.localhost",
            "http://tauri.localhost/assets/app.js",
            "https://tauri.localhost?v=1",
            "https://tauri.localhost#section",
        ] {
            assert!(is_trusted_app_origin(ok), "expected '{ok}' to be trusted");
        }

        for bad in [
            "",
            "https://example.com",
            "tauri://localhost.evil.com/",
            "tauri://localhost@evil.com/",
            "http://tauri.localhost:8080/",
            "http://tauri.localhost.attacker.example/",
            "http://localhost:14200/",
            "http://localhost:3000/",
            "file:///etc/passwd",
            "javascript:alert(1)",
        ] {
            assert!(
                !is_trusted_app_origin(bad),
                "expected '{bad}' to be rejected"
            );
        }

        #[cfg(debug_assertions)]
        {
            assert!(is_trusted_app_origin("http://localhost:1420"));
            assert!(is_trusted_app_origin("http://localhost:1420/index.html"));
            assert!(is_trusted_app_origin("http://127.0.0.1:1420/"));
        }

        #[cfg(not(debug_assertions))]
        {
            assert!(!is_trusted_app_origin("http://localhost:1420"));
            assert!(!is_trusted_app_origin("http://127.0.0.1:1420/"));
        }
    }

    #[test]
    fn window_title_for_language_maps_en_and_defaults_to_tr() {
        assert_eq!(
            window_title_for_language("en"),
            "Kabin — Simultaneous Interpreting Studio"
        );
        assert_eq!(
            window_title_for_language("tr"),
            "Kabin — Simültane Çeviri Stüdyosu"
        );
        assert_eq!(
            window_title_for_language("unknown"),
            "Kabin — Simültane Çeviri Stüdyosu"
        );
    }
}
