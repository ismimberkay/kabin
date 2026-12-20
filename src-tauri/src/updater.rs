use std::time::Duration;

use reqwest::StatusCode;
use semver::Version;
use serde::Deserialize;

use crate::models::UpdateCheckResult;

pub const DEFAULT_GITHUB_REPO: &str = "berkaymanci/kabin";

const GITHUB_API_BASE: &str = "https://api.github.com/repos";
const GITHUB_RELEASE_URL_PREFIX: &str = "https://github.com/";
const REQUEST_TIMEOUT_SECS: u64 = 8;

pub fn sanitize_release_url(url: Option<String>) -> Option<String> {
    url.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.starts_with(GITHUB_RELEASE_URL_PREFIX)
            && !trimmed.chars().any(char::is_whitespace)
        {
            Some(trimmed.to_string())
        } else {
            None
        }
    })
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    draft: bool,
}

pub fn parse_semver(raw: &str) -> Option<Version> {
    let trimmed = raw.trim();
    let normalized = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    Version::parse(normalized).ok()
}

pub fn is_newer_version(current: &str, latest: &str) -> Option<bool> {
    let current_ver = parse_semver(current)?;
    let latest_ver = parse_semver(latest)?;
    Some(latest_ver > current_ver)
}

pub fn resolve_github_repo(repo: Option<&str>) -> String {
    if let Some(explicit) = repo {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    if let Ok(env_repo) = std::env::var("KABIN_GITHUB_REPO") {
        let trimmed = env_repo.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    DEFAULT_GITHUB_REPO.to_string()
}

fn offline_result(current_version: &str, message: &str) -> UpdateCheckResult {
    UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version: None,
        update_available: false,
        release_url: None,
        release_notes: None,
        status: "offline".to_string(),
        message: message.to_string(),
    }
}

fn not_published_result(current_version: &str) -> UpdateCheckResult {
    UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version: None,
        update_available: false,
        release_url: None,
        release_notes: None,
        status: "not_published".to_string(),
        message: "Henüz yayınlanmış bir sürüm bulunamadı.".to_string(),
    }
}

pub fn evaluate_release_json(current_version: &str, payload: &str) -> UpdateCheckResult {
    let Ok(release) = serde_json::from_str::<GitHubRelease>(payload) else {
        return offline_result(
            current_version,
            "Güncelleme bilgisi okunamadı. Daha sonra tekrar dene.",
        );
    };

    if release.draft {
        return not_published_result(current_version);
    }

    let Some(latest_ver) = parse_semver(&release.tag_name) else {
        return offline_result(
            current_version,
            "Yayınlanan sürüm numarası çözümlenemedi.",
        );
    };

    let release_notes = release.body.and_then(|notes| {
        let trimmed = notes.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    });

    let release_url = sanitize_release_url(release.html_url);

    let update_available = parse_semver(current_version)
        .map(|current_ver| latest_ver > current_ver)
        .unwrap_or(false);

    if update_available {
        UpdateCheckResult {
            current_version: current_version.to_string(),
            latest_version: Some(latest_ver.to_string()),
            update_available: true,
            release_url,
            release_notes,
            status: "update_available".to_string(),
            message: format!("Yeni sürüm mevcut: v{latest_ver}"),
        }
    } else {
        UpdateCheckResult {
            current_version: current_version.to_string(),
            latest_version: Some(latest_ver.to_string()),
            update_available: false,
            release_url,
            release_notes,
            status: "up_to_date".to_string(),
            message: "Uygulama güncel.".to_string(),
        }
    }
}

pub async fn check_for_updates(current_version: &str, repo: Option<&str>) -> UpdateCheckResult {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .build()
    else {
        return offline_result(
            current_version,
            "Güncelleme istemcisi başlatılamadı.",
        );
    };

    check_for_updates_with_client(&client, current_version, repo).await
}

pub async fn check_for_updates_with_client(
    client: &reqwest::Client,
    current_version: &str,
    repo: Option<&str>,
) -> UpdateCheckResult {
    let resolved_repo = resolve_github_repo(repo);
    let url = format!("{GITHUB_API_BASE}/{resolved_repo}/releases/latest");

    let user_agent = format!("Kabin/{current_version}");
    let response = match client
        .get(&url)
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .header("User-Agent", user_agent)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(_) => {
            return offline_result(
                current_version,
                "Güncelleme sunucusuna ulaşılamadı. İnternet bağlantını kontrol et.",
            );
        }
    };

    if response.status() == StatusCode::NOT_FOUND {
        return not_published_result(current_version);
    }

    if !response.status().is_success() {
        return offline_result(
            current_version,
            "Güncelleme bilgisi şu an alınamadı. Daha sonra tekrar dene.",
        );
    }

    match response.text().await {
        Ok(body) => evaluate_release_json(current_version, &body),
        Err(_) => offline_result(
            current_version,
            "Güncelleme yanıtı okunamadı. Daha sonra tekrar dene.",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_stable_and_prerelease_versions() {
        assert_eq!(is_newer_version("0.1.0", "v0.2.0"), Some(true));
        assert_eq!(is_newer_version("0.1.0", "v0.1.0"), Some(false));
        assert_eq!(is_newer_version("0.2.0", "v0.1.9"), Some(false));
        assert_eq!(is_newer_version("0.2.0-beta.1", "v0.2.0"), Some(true));
        assert_eq!(is_newer_version("0.2.0", "v0.2.0-rc.1"), Some(false));
        assert_eq!(is_newer_version("0.1.0", "v0.2.0-beta.1"), Some(true));
        assert_eq!(is_newer_version("0.2.0-alpha.1", "v0.2.0-beta.1"), Some(true));
        assert_eq!(is_newer_version("0.1.0", "not-a-version"), None);
    }

    #[test]
    fn evaluate_release_json_detects_update_available() {
        let json = r#"{
            "tag_name": "v0.2.0",
            "html_url": "https://github.com/berkaymanci/kabin/releases/tag/v0.2.0",
            "body": "  Keyring support and archive search.  ",
            "draft": false
        }"#;

        let result = evaluate_release_json("0.1.0", json);
        assert_eq!(result.current_version, "0.1.0");
        assert_eq!(result.latest_version.as_deref(), Some("0.2.0"));
        assert!(result.update_available);
        assert_eq!(result.status, "update_available");
        assert_eq!(
            result.release_url.as_deref(),
            Some("https://github.com/berkaymanci/kabin/releases/tag/v0.2.0")
        );
        assert_eq!(
            result.release_notes.as_deref(),
            Some("Keyring support and archive search.")
        );
    }

    #[test]
    fn evaluate_release_json_handles_up_to_date_and_older_remote() {
        let same_json = r#"{
            "tag_name": "v0.1.0",
            "html_url": "https://github.com/berkaymanci/kabin/releases/tag/v0.1.0",
            "body": "   "
        }"#;
        let same = evaluate_release_json("0.1.0", same_json);
        assert!(!same.update_available);
        assert_eq!(same.status, "up_to_date");
        assert_eq!(same.latest_version.as_deref(), Some("0.1.0"));
        assert_eq!(same.release_notes, None);

        let older_json = r#"{
            "tag_name": "v0.1.9",
            "html_url": "https://github.com/berkaymanci/kabin/releases/tag/v0.1.9"
        }"#;
        let older = evaluate_release_json("0.2.0", older_json);
        assert!(!older.update_available);
        assert_eq!(older.status, "up_to_date");
        assert_eq!(older.latest_version.as_deref(), Some("0.1.9"));
    }

    #[test]
    fn evaluate_release_json_handles_draft_invalid_json_and_bad_tag() {
        let draft_json = r#"{"tag_name": "v0.3.0", "draft": true}"#;
        let draft = evaluate_release_json("0.1.0", draft_json);
        assert!(!draft.update_available);
        assert_eq!(draft.status, "not_published");

        let invalid = evaluate_release_json("0.1.0", "{broken json");
        assert!(!invalid.update_available);
        assert_eq!(invalid.status, "offline");
        assert_eq!(invalid.latest_version, None);

        let bad_tag = evaluate_release_json("0.1.0", r#"{"tag_name": "release-latest"}"#);
        assert!(!bad_tag.update_available);
        assert_eq!(bad_tag.status, "offline");
    }

    #[test]
    fn resolve_github_repo_prefers_explicit_repo() {
        assert_eq!(
            resolve_github_repo(Some("  custom-org/kabin  ")),
            "custom-org/kabin"
        );
    }

    #[test]
    fn evaluate_release_json_enforces_github_https_url_allowlist() {
        let disallowed_cases = [
            "http://github.com/berkaymanci/kabin/releases/tag/v0.2.0",
            "https://github.com.evil.example/berkaymanci/kabin/releases/tag/v0.2.0",
            "javascript:alert(1)",
            "file:///C:/Windows/System32/calc.exe",
            "https://evil.example/https://github.com/berkaymanci/kabin",
            "   ",
        ];

        for bad_url in disallowed_cases {
            let payload = format!(
                r#"{{"tag_name": "v0.2.0", "html_url": "{bad_url}", "draft": false}}"#
            );
            let result = evaluate_release_json("0.1.0", &payload);
            assert!(result.update_available);
            assert_eq!(result.release_url, None, "should reject {bad_url}");
        }

        let valid_payload = r#"{
            "tag_name": "v0.2.0",
            "html_url": "  https://github.com/berkaymanci/kabin/releases/tag/v0.2.0  ",
            "draft": false
        }"#;
        let valid = evaluate_release_json("0.1.0", valid_payload);
        assert_eq!(
            valid.release_url.as_deref(),
            Some("https://github.com/berkaymanci/kabin/releases/tag/v0.2.0")
        );
    }
}
