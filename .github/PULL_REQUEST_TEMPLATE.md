## Summary

Briefly describe what this pull request changes and why.

Closes #(issue)

## Type of Change

- [ ] Bug fix
- [ ] New feature
- [ ] Documentation / repository maintenance
- [ ] Refactoring or CI/tooling

## Verification

Confirm that you ran the relevant checks locally:

- [ ] `npx tsc --noEmit`
- [ ] `npm test`
- [ ] `npx vite build`
- [ ] `cargo fmt --check` (in `src-tauri/`)
- [ ] `cargo clippy --all-targets -- -D warnings` (in `src-tauri/`)
- [ ] `cargo test` (in `src-tauri/`)

## Security & Privacy Checklist

- [ ] No API keys, tokens, `.env` files, or personal local paths are included
- [ ] IPC path scoping, API key redaction, and CSP remain intact
