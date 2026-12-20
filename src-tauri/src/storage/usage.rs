use std::fs;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use chrono::Local;

use crate::models::DailyUsageStats;
use crate::storage::atomic_write;

fn usage_lock() -> &'static Mutex<()> {
    static USAGE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    USAGE_LOCK.get_or_init(|| Mutex::new(()))
}

pub fn today_date_string() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn load_usage_for_date_unlocked(config_dir: &Path, today: &str) -> DailyUsageStats {
    let path = config_dir.join("usage.json");
    let Ok(content) = fs::read_to_string(&path) else {
        return DailyUsageStats::fresh_for_date(today.to_string());
    };
    match serde_json::from_str::<DailyUsageStats>(&content) {
        Ok(stats) if stats.date == today => stats,
        _ => DailyUsageStats::fresh_for_date(today.to_string()),
    }
}

fn save_usage_unlocked(
    config_dir: &Path,
    stats: &DailyUsageStats,
) -> Result<DailyUsageStats, String> {
    fs::create_dir_all(config_dir).map_err(|e| {
        format!(
            "Failed to create usage directory {}: {e}",
            config_dir.display()
        )
    })?;

    let json_bytes = serde_json::to_vec_pretty(stats)
        .map_err(|e| format!("Failed to serialize usage stats: {e}"))?;
    let path = config_dir.join("usage.json");
    atomic_write(&path, &json_bytes)?;

    Ok(stats.clone())
}

pub fn load_usage_for_date(config_dir: &Path, today: &str) -> DailyUsageStats {
    let _guard = usage_lock().lock().unwrap_or_else(|e| e.into_inner());
    load_usage_for_date_unlocked(config_dir, today)
}

pub fn load_usage(config_dir: &Path) -> DailyUsageStats {
    let today = today_date_string();
    load_usage_for_date(config_dir, &today)
}

pub fn save_usage(config_dir: &Path, stats: &DailyUsageStats) -> Result<DailyUsageStats, String> {
    let _guard = usage_lock().lock().unwrap_or_else(|e| e.into_inner());
    save_usage_unlocked(config_dir, stats)
}

pub fn update_usage_for_date<F>(config_dir: &Path, today: &str, updater: F) -> DailyUsageStats
where
    F: FnOnce(&mut DailyUsageStats),
{
    let _guard = usage_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut stats = load_usage_for_date_unlocked(config_dir, today);
    updater(&mut stats);
    let _ = save_usage_unlocked(config_dir, &stats);
    stats
}

pub fn record_cache_hit(config_dir: &Path) -> DailyUsageStats {
    let today = today_date_string();
    update_usage_for_date(config_dir, &today, |stats| {
        stats.cache_hits_saved = stats.cache_hits_saved.saturating_add(1);
    })
}

pub fn record_gemini_tts_calls(config_dir: &Path, count: u32) -> DailyUsageStats {
    let today = today_date_string();
    let delta = count.max(1);
    update_usage_for_date(config_dir, &today, |stats| {
        stats.gemini_tts_calls = stats.gemini_tts_calls.saturating_add(delta);
    })
}

pub fn record_gemini_tts_call(config_dir: &Path) -> DailyUsageStats {
    record_gemini_tts_calls(config_dir, 1)
}

pub fn record_gemini_rate_limited(config_dir: &Path) -> DailyUsageStats {
    let today = today_date_string();
    update_usage_for_date(config_dir, &today, |stats| {
        stats.rate_limited_today = true;
    })
}

pub fn record_edge_tts_calls(config_dir: &Path, count: u32) -> DailyUsageStats {
    let today = today_date_string();
    let delta = count.max(1);
    update_usage_for_date(config_dir, &today, |stats| {
        stats.edge_tts_calls = stats.edge_tts_calls.saturating_add(delta);
    })
}

pub fn record_edge_tts_call(config_dir: &Path) -> DailyUsageStats {
    record_edge_tts_calls(config_dir, 1)
}

pub fn record_gemini_text_polish_call(config_dir: &Path) -> DailyUsageStats {
    let today = today_date_string();
    update_usage_for_date(config_dir, &today, |stats| {
        stats.gemini_text_polish_calls = stats.gemini_text_polish_calls.saturating_add(1);
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn missing_and_corrupt_files_fall_back_to_zeroed_today_stats() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");

        let missing = load_usage_for_date(&config_dir, "2026-12-20");
        assert_eq!(
            missing,
            DailyUsageStats::fresh_for_date("2026-12-20".to_string())
        );

        fs::create_dir_all(&config_dir).unwrap();
        fs::write(config_dir.join("usage.json"), b"{corrupt json").unwrap();

        let corrupt = load_usage_for_date(&config_dir, "2026-12-20");
        assert_eq!(
            corrupt,
            DailyUsageStats::fresh_for_date("2026-12-20".to_string())
        );
    }

    #[test]
    fn increments_persist_within_same_day() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");

        update_usage_for_date(&config_dir, "2026-12-20", |s| {
            s.gemini_tts_calls += 2;
            s.cache_hits_saved += 1;
        });
        update_usage_for_date(&config_dir, "2026-12-20", |s| {
            s.gemini_text_polish_calls += 3;
            s.edge_tts_calls += 1;
            s.rate_limited_today = true;
        });

        let loaded = load_usage_for_date(&config_dir, "2026-12-20");
        assert_eq!(loaded.date, "2026-12-20");
        assert_eq!(loaded.gemini_tts_calls, 2);
        assert_eq!(loaded.cache_hits_saved, 1);
        assert_eq!(loaded.gemini_text_polish_calls, 3);
        assert_eq!(loaded.edge_tts_calls, 1);
        assert!(loaded.rate_limited_today);
    }

    #[test]
    fn date_rollover_resets_all_counters_and_flags() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");

        update_usage_for_date(&config_dir, "2026-12-19", |s| {
            s.gemini_tts_calls = 9;
            s.cache_hits_saved = 4;
            s.gemini_text_polish_calls = 5;
            s.edge_tts_calls = 2;
            s.rate_limited_today = true;
        });

        let rolled = load_usage_for_date(&config_dir, "2026-12-20");
        assert_eq!(rolled.date, "2026-12-20");
        assert_eq!(rolled.gemini_tts_calls, 0);
        assert_eq!(rolled.cache_hits_saved, 0);
        assert_eq!(rolled.gemini_text_polish_calls, 0);
        assert_eq!(rolled.edge_tts_calls, 0);
        assert!(!rolled.rate_limited_today);

        let after_increment = update_usage_for_date(&config_dir, "2026-12-20", |s| {
            s.gemini_tts_calls += 1;
        });
        assert_eq!(after_increment.date, "2026-12-20");
        assert_eq!(after_increment.gemini_tts_calls, 1);
        assert!(!after_increment.rate_limited_today);
    }
}
