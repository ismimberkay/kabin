pub mod cache;
pub mod keyring_store;
pub mod sessions;
pub mod settings;
pub mod usage;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf, Prefix};
use std::time::Duration;
use uuid::Uuid;

pub(crate) fn reject_unc_and_device_paths(path: &Path) -> Result<(), String> {
    let raw = path.to_string_lossy();
    if raw.contains('\0') {
        return Err("Geçersiz dosya yolu: geçersiz karakter içeriyor.".to_string());
    }

    let trimmed = raw.trim();
    if trimmed.starts_with(r"\\") || trimmed.starts_with("//./") || trimmed.starts_with("//?/") {
        return Err("Güvenlik nedeniyle ağ (UNC) veya cihaz yollarına erişilemez.".to_string());
    }

    #[cfg(windows)]
    {
        if trimmed.starts_with('\\') || trimmed.starts_with('/') {
            return Err("Güvenlik nedeniyle ağ (UNC) veya cihaz yollarına erişilemez.".to_string());
        }
        let mut has_disk_prefix = false;
        for comp in path.components() {
            if let Component::Prefix(prefix) = comp {
                match prefix.kind() {
                    Prefix::Disk(_) => has_disk_prefix = true,
                    _ => {
                        return Err(
                            "Güvenlik nedeniyle ağ (UNC) veya cihaz yollarına erişilemez."
                                .to_string(),
                        );
                    }
                }
            }
        }
        if !has_disk_prefix {
            return Err("Geçersiz dosya yolu: tam sürücü yolu gereklidir.".to_string());
        }
    }

    #[cfg(not(windows))]
    {
        for comp in path.components() {
            if let Component::Prefix(prefix) = comp {
                if matches!(
                    prefix.kind(),
                    Prefix::UNC(_, _)
                        | Prefix::VerbatimUNC(_, _)
                        | Prefix::DeviceNS(_)
                        | Prefix::Verbatim(_)
                ) {
                    return Err(
                        "Güvenlik nedeniyle ağ (UNC) veya cihaz yollarına erişilemez.".to_string(),
                    );
                }
            }
        }
    }

    Ok(())
}

pub(crate) fn reject_unc_or_device_canonical(canonical: &Path) -> Result<(), String> {
    for comp in canonical.components() {
        if let Component::Prefix(prefix) = comp {
            if matches!(
                prefix.kind(),
                Prefix::UNC(_, _)
                    | Prefix::VerbatimUNC(_, _)
                    | Prefix::DeviceNS(_)
                    | Prefix::Verbatim(_)
            ) {
                return Err(
                    "Güvenlik nedeniyle ağ (UNC) veya cihaz yollarına erişilemez.".to_string(),
                );
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
pub(crate) fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    match path.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::VerbatimUNC(_, _) => {
                let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
                const VERBATIM_UNC: [u16; 8] = [
                    b'\\' as u16,
                    b'\\' as u16,
                    b'?' as u16,
                    b'\\' as u16,
                    b'U' as u16,
                    b'N' as u16,
                    b'C' as u16,
                    b'\\' as u16,
                ];
                if let Some(rest) = wide.strip_prefix(&VERBATIM_UNC) {
                    let mut out = Vec::with_capacity(2 + rest.len());
                    out.push(b'\\' as u16);
                    out.push(b'\\' as u16);
                    out.extend_from_slice(rest);
                    PathBuf::from(std::ffi::OsString::from_wide(&out))
                } else {
                    path.to_path_buf()
                }
            }
            Prefix::VerbatimDisk(_) => {
                let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
                const VERBATIM: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
                if let Some(rest) = wide.strip_prefix(&VERBATIM) {
                    PathBuf::from(std::ffi::OsString::from_wide(rest))
                } else {
                    path.to_path_buf()
                }
            }
            _ => path.to_path_buf(),
        },
        _ => path.to_path_buf(),
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    path.to_path_buf()
}

pub(crate) fn atomic_write(target: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_with_mode(target, bytes, false)
}

pub(crate) fn atomic_write_with_mode(
    target: &Path,
    bytes: &[u8],
    restrict_permissions: bool,
) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Invalid target path: {}", target.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp_path = parent.join(format!(".{file_name}.{}.tmp", Uuid::new_v4()));

    let write_result = (|| -> std::io::Result<()> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        if restrict_permissions {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        #[cfg(not(unix))]
        let _ = restrict_permissions;

        let mut file = opts.open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to write temp file {}: {e}",
            tmp_path.display()
        ));
    }

    let mut last_err = None;
    for attempt in 0..5u32 {
        match fs::rename(&tmp_path, target) {
            Ok(()) => return Ok(()),
            Err(e) => {
                let is_windows_sharing_err = {
                    #[cfg(windows)]
                    {
                        matches!(e.raw_os_error(), Some(32 | 33))
                    }
                    #[cfg(not(windows))]
                    {
                        false
                    }
                };
                let retryable = is_windows_sharing_err
                    || matches!(
                        e.kind(),
                        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::AlreadyExists
                    );
                last_err = Some(e);
                if !retryable || attempt == 4 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10u64 << attempt));
            }
        }
    }

    let _ = fs::remove_file(&tmp_path);
    let err = last_err
        .map(|e| e.to_string())
        .unwrap_or_else(|| "unknown error".to_string());
    Err(format!(
        "Failed to finalize file {}: {err}",
        target.display()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn rejects_nt_object_manager_and_canonical_unc_paths() {
        for bad in [
            r"\??\UNC\127.0.0.1\c$\Windows\win.ini",
            r"\??\Global\UNC\attacker\share\file.txt",
            r"\Device\HarddiskVolume1\Windows\win.ini",
            r"\GLOBAL??\C:\Windows\win.ini",
            r"/??/UNC/attacker/share/file.txt",
            r"\\attacker\share\file.txt",
            r"\\.\CON",
            r"\\?\C:\Windows\win.ini",
            r"relative\file.txt",
        ] {
            assert!(
                reject_unc_and_device_paths(Path::new(bad)).is_err(),
                "expected '{bad}' to be rejected"
            );
        }

        assert!(reject_unc_and_device_paths(Path::new(r"C:\Users\demo\speech.txt")).is_ok());

        for bad_canon in [
            r"\\?\UNC\127.0.0.1\c$\Windows\win.ini",
            r"\\attacker\share\file.txt",
            r"\\.\PhysicalDrive0",
            r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\Windows\win.ini",
            r"\\?\GLOBALROOT\Device\HarddiskVolumeShadowCopy1\Windows\System32\config\SAM",
        ] {
            assert!(
                reject_unc_or_device_canonical(Path::new(bad_canon)).is_err(),
                "expected canonical '{bad_canon}' to be rejected"
            );
        }

        assert!(reject_unc_or_device_canonical(Path::new(r"\\?\C:\Users\demo\speech.txt")).is_ok());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn strip_windows_verbatim_prefix_preserves_verbatim_volume_guids() {
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Users\demo\Kabin")),
            PathBuf::from(r"C:\Users\demo\Kabin")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\server\share\Kabin")),
            PathBuf::from(r"\\server\share\Kabin")
        );
        let volume_guid = r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\Kabin";
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(volume_guid)),
            PathBuf::from(volume_guid)
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"C:\Users\demo\Kabin")),
            PathBuf::from(r"C:\Users\demo\Kabin")
        );
    }

    #[test]
    fn rejects_null_bytes_and_unc_prefixes_cross_platform() {
        for bad in [
            "valid\0hidden.txt",
            r"\\attacker\share\file.txt",
            r"\\.\CON",
            r"\\?\C:\Windows\win.ini",
            "//./PhysicalDrive0",
            "//?/UNC/attacker/share/file.txt",
        ] {
            assert!(
                reject_unc_and_device_paths(Path::new(bad)).is_err(),
                "expected '{bad}' to be rejected"
            );
        }

        #[cfg(windows)]
        assert!(reject_unc_and_device_paths(Path::new(r"C:\Users\demo\speech.txt")).is_ok());
        #[cfg(not(windows))]
        assert!(reject_unc_and_device_paths(Path::new("/tmp/kabin/speech.txt")).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_with_mode_enforces_0600_permissions() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("secret.json");
        atomic_write_with_mode(&target, b"{\"secret\":true}", true).unwrap();

        let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
}
