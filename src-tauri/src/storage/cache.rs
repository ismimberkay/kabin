use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use sha2::{Digest, Sha256};

use crate::models::CacheStats;
use crate::storage::atomic_write;

/// Callers performing multi-file sidecar + audio operations should hold this lock;
/// `lookup_cache` and `write_cache` remain lock-free internally to avoid self-deadlock.
pub fn cache_lock() -> &'static Mutex<()> {
    static CACHE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    CACHE_LOCK.get_or_init(|| Mutex::new(()))
}

pub fn build_cache_key(
    text: &str,
    language: &str,
    speed: &str,
    tone: &str,
    engine: &str,
    voice: &str,
) -> String {
    let normalized_text = text.replace("\r\n", "\n").replace('\r', "\n");
    let normalized_text = normalized_text.trim();

    let mut hasher = Sha256::new();
    hasher.update(normalized_text.as_bytes());
    hasher.update([0u8]);
    hasher.update(language.trim().as_bytes());
    hasher.update([0u8]);
    hasher.update(speed.trim().as_bytes());
    hasher.update([0u8]);
    hasher.update(tone.trim().as_bytes());
    hasher.update([0u8]);
    hasher.update(engine.trim().as_bytes());
    hasher.update([0u8]);
    hasher.update(voice.trim().as_bytes());

    hex::encode(hasher.finalize())
}

pub fn lookup_cache(cache_dir: &Path, key: &str) -> Option<(PathBuf, String)> {
    let candidates = [("wav", "audio/wav"), ("mp3", "audio/mpeg")];
    for (ext, mime) in candidates {
        let path = cache_dir.join(format!("{key}.{ext}"));
        if let Ok(meta) = fs::metadata(&path) {
            if meta.is_file() && meta.len() > 0 {
                return Some((path, mime.to_string()));
            }
        }
    }
    None
}

pub fn write_cache(
    cache_dir: &Path,
    key: &str,
    ext: &str,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    let clean_ext = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    if clean_ext.is_empty() {
        return Err("Cache file extension cannot be empty".to_string());
    }

    fs::create_dir_all(cache_dir).map_err(|e| {
        format!(
            "Failed to create cache directory {}: {e}",
            cache_dir.display()
        )
    })?;

    let target = cache_dir.join(format!("{key}.{clean_ext}"));
    atomic_write(&target, bytes)?;
    Ok(target)
}

fn is_cached_audio_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("wav") || ext.eq_ignore_ascii_case("mp3"))
        .unwrap_or(false)
}

fn is_timing_sidecar_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|name| name.to_ascii_lowercase().ends_with(".timing.json"))
        .unwrap_or(false)
}

fn normalize_stem_key(stem: &str) -> String {
    #[cfg(windows)]
    {
        stem.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        stem.to_string()
    }
}

fn audio_cache_stem(path: &Path) -> Option<String> {
    let stem = path.file_stem()?.to_str()?;
    if stem.is_empty() {
        None
    } else {
        Some(normalize_stem_key(stem))
    }
}

fn timing_sidecar_stem(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    const SUFFIX: &str = ".timing.json";
    if name.len() > SUFFIX.len() && name[name.len() - SUFFIX.len()..].eq_ignore_ascii_case(SUFFIX) {
        Some(normalize_stem_key(&name[..name.len() - SUFFIX.len()]))
    } else {
        None
    }
}

fn get_cache_stats_unlocked(cache_dir: &Path) -> Result<CacheStats, String> {
    let cache_dir_str = cache_dir.to_string_lossy().to_string();
    if !cache_dir.exists() {
        return Ok(CacheStats {
            entry_count: 0,
            total_bytes: 0,
            cache_dir: cache_dir_str,
        });
    }

    let entries = match fs::read_dir(cache_dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(CacheStats {
                entry_count: 0,
                total_bytes: 0,
                cache_dir: cache_dir_str,
            });
        }
        Err(e) => {
            return Err(format!(
                "Failed to read cache directory {}: {e}",
                cache_dir.display()
            ));
        }
    };

    let mut entry_count = 0usize;
    let mut total_bytes = 0u64;

    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format!("Failed to inspect cache entry: {e}")),
        };
        let path = entry.path();
        let is_audio = is_cached_audio_file(&path);
        let is_sidecar = !is_audio && is_timing_sidecar_file(&path);
        if !is_audio && !is_sidecar {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                if is_audio {
                    entry_count += 1;
                }
                total_bytes += meta.len();
            }
        }
    }

    Ok(CacheStats {
        entry_count,
        total_bytes,
        cache_dir: cache_dir_str,
    })
}

pub fn get_cache_stats(cache_dir: &Path) -> Result<CacheStats, String> {
    let _guard = cache_lock().lock().unwrap_or_else(|e| e.into_inner());
    get_cache_stats_unlocked(cache_dir)
}

pub fn clear_cache(cache_dir: &Path) -> Result<CacheStats, String> {
    clear_cache_with(cache_dir, |path| fs::remove_file(path))
}

fn clear_cache_with<F>(cache_dir: &Path, mut remove_fn: F) -> Result<CacheStats, String>
where
    F: FnMut(&Path) -> std::io::Result<()>,
{
    let _guard = cache_lock().lock().unwrap_or_else(|e| e.into_inner());
    if !cache_dir.exists() {
        return get_cache_stats_unlocked(cache_dir);
    }

    let entries = match fs::read_dir(cache_dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return get_cache_stats_unlocked(cache_dir);
        }
        Err(e) => {
            return Err(format!(
                "Failed to read cache directory {}: {e}",
                cache_dir.display()
            ));
        }
    };

    let mut audio_paths = Vec::new();
    let mut sidecar_paths = Vec::new();
    let mut first_error: Option<String> = None;

    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => {
                if first_error.is_none() {
                    first_error = Some(format!("Failed to inspect cache entry: {e}"));
                }
                continue;
            }
        };
        let path = entry.path();
        let is_audio = is_cached_audio_file(&path);
        let is_sidecar = !is_audio && is_timing_sidecar_file(&path);
        if !is_audio && !is_sidecar {
            continue;
        }
        match entry.metadata() {
            Ok(meta) if meta.is_file() => {
                if is_audio {
                    audio_paths.push(path);
                } else {
                    sidecar_paths.push(path);
                }
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                if first_error.is_none() {
                    first_error = Some(format!(
                        "Failed to inspect cached file {}: {e}",
                        path.display()
                    ));
                }
            }
        }
    }

    let mut failed_audio_stems: HashSet<String> = HashSet::new();

    for path in audio_paths {
        if let Err(e) = remove_fn(&path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                if let Some(stem) = audio_cache_stem(&path) {
                    failed_audio_stems.insert(stem);
                }
                if first_error.is_none() {
                    first_error = Some(format!(
                        "Failed to remove cached file {}: {e}",
                        path.display()
                    ));
                }
            }
        }
    }

    for path in sidecar_paths {
        if let Some(stem) = timing_sidecar_stem(&path) {
            if failed_audio_stems.contains(&stem) {
                continue;
            }
        }
        if let Err(e) = remove_fn(&path) {
            if e.kind() != std::io::ErrorKind::NotFound && first_error.is_none() {
                first_error = Some(format!(
                    "Failed to remove cached file {}: {e}",
                    path.display()
                ));
            }
        }
    }

    if let Some(err) = first_error {
        return Err(err);
    }

    get_cache_stats_unlocked(cache_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn cache_key_is_deterministic_and_normalizes_text() {
        let k1 = build_cache_key(
            "  Hello\r\nWorld  ",
            "en",
            "normal",
            "neutral",
            "gemini",
            "Kore",
        );
        let k2 = build_cache_key("Hello\nWorld", "en", "normal", "neutral", "gemini", "Kore");
        let k3 = build_cache_key("Hello\nWorld", "en", "fast", "neutral", "gemini", "Kore");
        let k4 = build_cache_key("ab", "c", "d", "e", "f", "g");
        let k5 = build_cache_key("a", "bc", "d", "e", "f", "g");

        assert_eq!(k1, k2);
        assert_eq!(k1.len(), 64);
        assert_ne!(k1, k3);
        assert_ne!(k4, k5);
    }

    #[test]
    fn cache_key_normalizes_crlf_cr_and_lf_identically() {
        let crlf = build_cache_key(
            "Hello\r\nWorld",
            "en",
            "normal",
            "neutral",
            "gemini",
            "Kore",
        );
        let cr = build_cache_key("Hello\rWorld", "en", "normal", "neutral", "gemini", "Kore");
        let lf = build_cache_key("Hello\nWorld", "en", "normal", "neutral", "gemini", "Kore");
        assert_eq!(crlf, lf);
        assert_eq!(cr, lf);
    }

    #[test]
    fn write_lookup_stats_and_clear_cache() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("tts-cache");

        let empty_stats = get_cache_stats(&cache_dir).unwrap();
        assert_eq!(empty_stats.entry_count, 0);
        assert_eq!(empty_stats.total_bytes, 0);
        assert!(lookup_cache(&cache_dir, "missing").is_none());

        let wav_key = build_cache_key("test wav", "en", "1.0", "formal", "gemini", "Kore");
        let mp3_key = build_cache_key("test mp3", "tr", "1.0", "formal", "edge", "Ahmet");

        let wav_path = write_cache(&cache_dir, &wav_key, "wav", b"RIFF1234").unwrap();
        let mp3_path = write_cache(&cache_dir, &mp3_key, ".mp3", b"ID3567890").unwrap();
        let keep_file = cache_dir.join("notes.json");
        fs::write(&keep_file, b"{}").unwrap();
        let empty_key = "emptyfile";
        fs::write(cache_dir.join(format!("{empty_key}.wav")), b"").unwrap();

        assert_eq!(
            lookup_cache(&cache_dir, &wav_key),
            Some((wav_path.clone(), "audio/wav".to_string()))
        );
        assert_eq!(
            lookup_cache(&cache_dir, &mp3_key),
            Some((mp3_path.clone(), "audio/mpeg".to_string()))
        );
        assert!(lookup_cache(&cache_dir, empty_key).is_none());

        let stats = get_cache_stats(&cache_dir).unwrap();
        assert_eq!(stats.entry_count, 3);
        assert_eq!(stats.total_bytes, 8 + 9);

        let after_clear = clear_cache(&cache_dir).unwrap();
        assert_eq!(after_clear.entry_count, 0);
        assert_eq!(after_clear.total_bytes, 0);
        assert!(!wav_path.exists());
        assert!(!mp3_path.exists());
        assert!(keep_file.exists());
    }

    #[test]
    fn stats_and_clear_cache_include_timing_sidecar_files() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("tts-cache");

        let key = build_cache_key("timed speech", "en", "1.0", "formal", "edge", "Andrew");
        let audio_path = write_cache(&cache_dir, &key, "mp3", b"ID3AUDIO").unwrap();
        let timing_path = cache_dir.join(format!("{key}.timing.json"));
        fs::write(&timing_path, b"[{\"chunkIndex\":0}]").unwrap();
        let orphan_timing = cache_dir.join("orphan.timing.json");
        fs::write(&orphan_timing, b"[]").unwrap();
        let unrelated = cache_dir.join("keep.json");
        fs::write(&unrelated, b"{}").unwrap();

        let stats = get_cache_stats(&cache_dir).unwrap();
        assert_eq!(stats.entry_count, 1);
        assert_eq!(stats.total_bytes, 8 + 18 + 2);

        let cleared = clear_cache(&cache_dir).unwrap();
        assert_eq!(cleared.entry_count, 0);
        assert_eq!(cleared.total_bytes, 0);
        assert!(!audio_path.exists());
        assert!(!timing_path.exists());
        assert!(!orphan_timing.exists());
        assert!(unrelated.exists());
    }

    #[test]
    fn clear_cache_preserves_timing_sidecar_when_audio_removal_fails() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("tts-cache");

        let locked_key = build_cache_key("locked speech", "en", "1.0", "formal", "edge", "Andrew");
        let free_key = build_cache_key("free speech", "en", "1.0", "formal", "gemini", "Kore");
        let missing_key = build_cache_key("raced speech", "en", "1.0", "formal", "gemini", "Puck");

        let locked_audio = write_cache(&cache_dir, &locked_key, "mp3", b"LOCKED_MP3").unwrap();
        let locked_timing = cache_dir.join(format!("{locked_key}.timing.json"));
        fs::write(&locked_timing, b"[{\"chunkIndex\":0}]").unwrap();

        let free_audio = write_cache(&cache_dir, &free_key, "wav", b"RIFF_FREE").unwrap();
        let free_timing = cache_dir.join(format!("{free_key}.timing.json"));
        fs::write(&free_timing, b"[{\"chunkIndex\":1}]").unwrap();

        let missing_audio = write_cache(&cache_dir, &missing_key, "wav", b"RIFF_GONE").unwrap();
        let missing_timing = cache_dir.join(format!("{missing_key}.timing.json"));
        fs::write(&missing_timing, b"[]").unwrap();

        let err = clear_cache_with(&cache_dir, |path| {
            if path == locked_audio {
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "simulated sharing violation",
                ))
            } else if path == missing_audio {
                let _ = fs::remove_file(path);
                Err(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "already removed",
                ))
            } else {
                fs::remove_file(path)
            }
        });

        assert!(err.is_err());
        assert!(locked_audio.exists());
        assert!(
            locked_timing.exists(),
            "timing sidecar for locked audio must be preserved"
        );
        assert!(!free_audio.exists());
        assert!(!free_timing.exists());
        assert!(!missing_timing.exists());
    }

    #[cfg(windows)]
    #[test]
    fn clear_cache_preserves_timing_sidecar_for_os_locked_audio() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("tts-cache");
        let key = build_cache_key("os locked", "en", "1.0", "formal", "edge", "Andrew");
        let audio_path = write_cache(&cache_dir, &key, "mp3", b"ID3LOCKED").unwrap();
        let timing_path = cache_dir.join(format!("{key}.timing.json"));
        fs::write(&timing_path, b"[{\"chunkIndex\":0}]").unwrap();

        let lock_handle = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&audio_path)
            .unwrap();

        assert!(clear_cache(&cache_dir).is_err());
        assert!(audio_path.exists());
        assert!(timing_path.exists());

        drop(lock_handle);
        let cleared = clear_cache(&cache_dir).unwrap();
        assert_eq!(cleared.entry_count, 0);
        assert!(!audio_path.exists());
        assert!(!timing_path.exists());
    }
}
