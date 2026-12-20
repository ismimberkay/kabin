pub const DEFAULT_KEYRING_SERVICE: &str = "app.kabin.studio";
pub const DEFAULT_KEYRING_USER: &str = "gemini_api_key";

pub trait SecretStore: Send + Sync {
    fn get_secret(&self) -> Result<Option<String>, String>;
    fn set_secret(&self, secret: &str) -> Result<(), String>;
    fn delete_secret(&self) -> Result<(), String>;
}

pub struct OsKeyringStore {
    service: String,
    username: String,
}

impl OsKeyringStore {
    pub fn new() -> Self {
        Self {
            service: DEFAULT_KEYRING_SERVICE.to_string(),
            username: DEFAULT_KEYRING_USER.to_string(),
        }
    }

    pub fn with_entry(service: impl Into<String>, username: impl Into<String>) -> Self {
        Self {
            service: service.into(),
            username: username.into(),
        }
    }

    fn entry(&self) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&self.service, &self.username)
            .map_err(|e| format!("Failed to initialize OS keyring entry: {e}"))
    }
}

impl Default for OsKeyringStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SecretStore for OsKeyringStore {
    fn get_secret(&self) -> Result<Option<String>, String> {
        let entry = self.entry()?;
        match entry.get_password() {
            Ok(value) => {
                let trimmed = value.trim().to_string();
                if trimmed.is_empty() {
                    Ok(None)
                } else {
                    Ok(Some(trimmed))
                }
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("Failed to read secret from OS keyring: {e}")),
        }
    }

    fn set_secret(&self, secret: &str) -> Result<(), String> {
        let trimmed = crate::storage::settings::validate_gemini_api_key(secret)?;
        let entry = self.entry()?;
        entry
            .set_password(trimmed)
            .map_err(|e| format!("Failed to store secret in OS keyring: {e}"))
    }

    fn delete_secret(&self) -> Result<(), String> {
        let entry = self.entry()?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Failed to delete secret from OS keyring: {e}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn os_keyring_set_secret_rejects_invalid_secrets_before_touching_backend() {
        let store = OsKeyringStore::with_entry("app.kabin.studio.unused.test", "unused_test_user");
        let oversized = "A".repeat(513);

        for invalid in [
            "",
            "   ",
            "AIza key with spaces",
            "AIza\tkey",
            "AIza\nkey",
            "AIza\rkey",
            "AIza\0key",
            "AIzaTürkçeKarakter",
            oversized.as_str(),
        ] {
            assert!(
                store.set_secret(invalid).is_err(),
                "expected invalid secret to be rejected before OS keyring call"
            );
        }
    }
}
