#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn is_pdf_worker_invocation<I>(mut args: I) -> bool
where
    I: Iterator<Item = std::ffi::OsString>,
{
    args.nth(1).as_deref()
        == Some(std::ffi::OsStr::new(
            kabin_lib::docx_reader::PDF_WORKER_FLAG,
        ))
}

fn main() {
    if is_pdf_worker_invocation(std::env::args_os()) {
        std::process::exit(kabin_lib::docx_reader::run_pdf_worker_from_stdin());
    }
    kabin_lib::run()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    #[cfg(windows)]
    fn invalid_utf8_os_string() -> OsString {
        use std::os::windows::ffi::OsStringExt;
        OsString::from_wide(&[b'C' as u16, b':' as u16, b'\\' as u16, 0xD800, b'k' as u16])
    }

    #[cfg(unix)]
    fn invalid_utf8_os_string() -> OsString {
        use std::os::unix::ffi::OsStringExt;
        OsString::from_vec(vec![b'/', 0xFF, 0xFE, b'k'])
    }

    #[test]
    fn pdf_worker_arg_check_handles_non_unicode_argv_without_panic() {
        let non_utf8_exe = invalid_utf8_os_string();
        let non_utf8_arg = invalid_utf8_os_string();
        let flag = OsString::from(kabin_lib::docx_reader::PDF_WORKER_FLAG);

        assert!(is_pdf_worker_invocation(
            vec![non_utf8_exe.clone(), flag].into_iter()
        ));
        assert!(!is_pdf_worker_invocation(
            vec![non_utf8_exe.clone(), non_utf8_arg].into_iter()
        ));
        assert!(!is_pdf_worker_invocation(vec![non_utf8_exe].into_iter()));
    }
}
