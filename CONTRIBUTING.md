# Contributing to Kabin

Thank you for your interest in contributing to Kabin.

## Prerequisites

- **Node.js:** `22` or newer (`npm` included)
- **Rust:** stable toolchain with `rustfmt` and `clippy` (`rustup component add rustfmt clippy`)
- **Platform prerequisites for Tauri v2:**
  - **Windows:** WebView2 Runtime and Visual Studio C++ Build Tools
  - **macOS (13.3+):** Xcode Command Line Tools (`xcode-select --install`)
  - **Linux (Ubuntu / Debian):**
    ```bash
    sudo apt-get update
    sudo apt-get install -y \
      build-essential curl wget file pkg-config \
      libxdo-dev libssl-dev libgtk-3-dev \
      libayatana-appindicator3-dev librsvg2-dev \
      libwebkit2gtk-4.1-dev libdbus-1-dev \
      libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev \
      gstreamer1.0-tools gstreamer1.0-plugins-base \
      gstreamer1.0-plugins-good gstreamer1.0-plugins-bad \
      gstreamer1.0-libav patchelf
    ```
    *(When bundling `.AppImage` packages via `npm run tauri build`, also install `libfuse2` on Ubuntu 22.04 / Debian 12 or `libfuse2t64` on Ubuntu 24.04+.)*

## Local Development

1. Fork and clone the repository:
   ```bash
   git clone https://github.com/ismimberkay/kabin.git
   cd kabin
   npm ci
   ```
2. Start the desktop application in development mode:
   ```bash
   npm run tauri dev
   ```
   Development mode mounts the in-app developer tools drawer (`DevToolsPanel`, opened via the bottom-right `DEV` button) and binds `Ctrl/Cmd+Shift+R` to reload the WebView. Production builds (`npm run tauri build`) omit it automatically.

3. When testing update checks against a fork, override the target GitHub repository (debug/development builds only):
   ```bash
   # macOS / Linux
   KABIN_GITHUB_REPO="your-user/kabin" npm run tauri dev

   # Windows PowerShell
   $env:KABIN_GITHUB_REPO = "your-user/kabin"; npm run tauri dev
   ```

## Code Style & Security Expectations

- Keep TypeScript strictly typed (`npx tsc --noEmit` must pass cleanly).
- Format Rust code with `cargo fmt` and resolve all `cargo clippy --all-targets -- -D warnings` diagnostics.
- Preserve existing IPC security invariants:
  - Keep filesystem reads/opens canonicalized and scoped to Kabin's application directories.
  - Never send raw API keys over Tauri IPC to the frontend.
  - Keep the CSP in `src-tauri/tauri.conf.json` minimal and avoid unnecessary Tauri capabilities.
- Never commit API keys, `.env` files, personal paths, or generated recordings.

## Running Checks & Tests

Run the same checks enforced by CI before opening a pull request:

```bash
# Frontend type-check, tests, and bundle
npx tsc --noEmit
npm test
npx vite build

# Rust formatting, lint, and tests
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

## Pull Request Guidelines

- Open an issue first for substantial features or architectural changes so scope can be agreed upon early.
- Keep pull requests focused on a single bug fix or feature.
- Add or update Vitest (`src/audio/__tests__/`) or Rust (`#[cfg(test)]`) unit tests for logic changes.
- Verify that all frontend and Rust checks pass locally before requesting review.
- Fill out the pull request template accurately and link any related issues.
