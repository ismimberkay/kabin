use crate::models::SourceDocument;
use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use zip::ZipArchive;

const MAX_SOURCE_FILE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_DOCX_XML_BYTES: u64 = 20 * 1024 * 1024;
const MAX_DOCX_RELS_BYTES: u64 = 1024 * 1024;
const MAX_PDF_PAGES: usize = 200;
const MAX_PDF_PAGES_NODES: usize = 500;
const MAX_PDF_STREAMS: usize = 4_000;
const MAX_PDF_FILTER_CHAIN: usize = 8;
const MAX_PDF_OBJ_STREAMS: usize = 500;
const MAX_PDF_OBJSTM_OBJECTS: usize = 10_000;
const MAX_PDF_LITERAL_STRING_BYTES: usize = 65_536;
const MAX_PDF_FILTER_ARRAY_SCAN_BYTES: usize = 65_536;
const MAX_PDF_TEXT_BYTES: usize = 2 * 1024 * 1024;
const MAX_PDF_WORKER_STDOUT_BYTES: usize = MAX_PDF_TEXT_BYTES * 2 + 64 * 1024;
const PDF_WORKER_MEMORY_LIMIT_BYTES: usize = 512 * 1024 * 1024;
pub const PDF_WORKER_FLAG: &str = "--kabin-internal-extract-pdf";
const PDF_ISOLATED_CRASH_ERROR: &str =
    "PDF dosyası güvenli şekilde çözümlenemedi (bozuk veya aşırı karmaşık yapı).";
pub const PDF_EXTRACT_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum PdfWorkerResponse {
    Ok(Vec<String>),
    Err(String),
}

pub(crate) fn validate_user_readable_file_path(path: &Path) -> Result<PathBuf, String> {
    crate::storage::reject_unc_and_device_paths(path)?;
    let canonical = std::fs::canonicalize(path).map_err(|e| {
        format!(
            "Dosya bulunamadı veya erişilemedi ({}): {e}",
            path.display()
        )
    })?;
    crate::storage::reject_unc_or_device_canonical(&canonical)?;
    if !canonical.is_file() {
        return Err("Seçilen yol geçerli bir dosya değil.".to_string());
    }

    let file_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Geçersiz dosya adı.".to_string())?;
    if file_name.starts_with('.') {
        return Err("Gizli dosyalar (nokta ile başlayanlar) okunamaz.".to_string());
    }

    let canonical_temp_dir = std::env::temp_dir().canonicalize().ok();

    let is_under_temp = canonical_temp_dir
        .as_ref()
        .map(|tmp| canonical.starts_with(tmp))
        .unwrap_or(false);

    const SENSITIVE_DIRS: &[&str] = &[
        ".ssh",
        ".aws",
        ".gnupg",
        ".gpg",
        ".kube",
        ".docker",
        ".git",
        ".svn",
        ".hg",
        ".azure",
        ".gcloud",
        ".config",
        ".password-store",
        ".terraform",
        ".npm",
        ".cargo",
        ".rustup",
        ".local",
    ];

    if let Some(parent) = canonical.parent() {
        for comp in parent.components() {
            if let Component::Normal(os_str) = comp {
                let seg = os_str.to_string_lossy();
                let lower = seg.to_ascii_lowercase();
                if SENSITIVE_DIRS.contains(&lower.as_str()) {
                    return Err(format!(
                        "Güvenlik nedeniyle hassas sistem/kimlik klasörlerinden dosya okunamaz: {seg}"
                    ));
                }
                if seg.starts_with('.') {
                    let allowed_tempfile_dir = is_under_temp && seg.starts_with(".tmp");
                    if !allowed_tempfile_dir {
                        return Err(format!(
                            "Güvenlik nedeniyle gizli klasörlerden dosya okunamaz: {seg}"
                        ));
                    }
                }
            }
        }
    }

    Ok(canonical)
}

pub(crate) fn read_file_bounded(
    path: &Path,
    max_bytes: u64,
    oversized_message: &str,
) -> Result<Vec<u8>, String> {
    let file =
        File::open(path).map_err(|e| format!("Dosya açılamadı ({}): {e}", path.display()))?;
    if file
        .metadata()
        .map(|m| m.len() > max_bytes)
        .unwrap_or(false)
    {
        return Err(oversized_message.to_string());
    }
    let mut bytes = Vec::new();
    file.take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Dosya okunamadı ({}): {e}", path.display()))?;
    if bytes.len() as u64 > max_bytes {
        return Err(oversized_message.to_string());
    }
    Ok(bytes)
}

pub fn parse_text_document(title: String, raw_text: &str) -> SourceDocument {
    let cleaned = raw_text.strip_prefix('\u{feff}').unwrap_or(raw_text);
    let normalized = cleaned.replace("\r\n", "\n").replace('\r', "\n");

    let paragraphs: Vec<String> = normalized
        .split('\n')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(ToOwned::to_owned)
        .collect();

    build_document(title, paragraphs)
}

pub fn read_source_document(path: &Path) -> Result<SourceDocument, String> {
    let canonical = validate_user_readable_file_path(path)?;

    let title = canonical
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Untitled")
        .to_string();

    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .ok_or_else(|| "File has no extension. Expected .txt, .docx, or .pdf.".to_string())?;

    if !matches!(ext.as_str(), "txt" | "docx" | "pdf") {
        return Err(format!(
            "Unsupported file format '.{ext}'. Expected .txt, .docx, or .pdf."
        ));
    }

    let raw_bytes = read_file_bounded(
        &canonical,
        MAX_SOURCE_FILE_BYTES,
        "Dosya boyutu 25 MB sınırını aşıyor; lütfen daha küçük bir belge seçin.",
    )?;

    match ext.as_str() {
        "txt" => {
            let raw = String::from_utf8(raw_bytes)
                .map_err(|e| format!("Failed to decode text file as UTF-8: {e}"))?;
            let doc = parse_text_document(title, &raw);
            enforce_extracted_text_limit(&doc.paragraphs)?;
            Ok(doc)
        }
        "docx" => {
            let xml = extract_docx_document_xml_from_bytes(raw_bytes)?;
            let paragraphs = parse_docx_xml(&xml)?;
            enforce_extracted_text_limit(&paragraphs)?;
            Ok(build_document(title, paragraphs))
        }
        "pdf" => {
            #[cfg(test)]
            let paragraphs = extract_pdf_paragraphs_from_bytes(&raw_bytes)?;
            #[cfg(not(test))]
            let paragraphs = extract_pdf_paragraphs_isolated(&raw_bytes, PDF_EXTRACT_TIMEOUT)?;
            Ok(build_document(title, paragraphs))
        }
        _ => unreachable!(),
    }
}

fn enforce_extracted_text_limit(paragraphs: &[String]) -> Result<(), String> {
    let total_bytes = paragraphs
        .iter()
        .fold(0usize, |acc, p| acc.saturating_add(p.len()));
    if total_bytes > MAX_PDF_TEXT_BYTES {
        return Err(
            "Belgeden çıkarılan metin 2 MB güvenlik sınırını aşıyor; lütfen daha kısa bir belge seçin."
                .to_string(),
        );
    }
    Ok(())
}

fn build_document(title: String, paragraphs: Vec<String>) -> SourceDocument {
    let word_count = paragraphs
        .iter()
        .map(|p| p.split_whitespace().count())
        .sum();
    let text = paragraphs.join("\n\n");

    SourceDocument {
        title,
        text,
        paragraphs,
        word_count,
    }
}

fn normalize_docx_rel_target(target: &str) -> Result<String, String> {
    let trimmed = target.trim();
    if trimmed.is_empty() || trimmed.contains(['\0', '\\', ':']) {
        return Err("Invalid DOCX officeDocument relationship target.".to_string());
    }
    let relative = trimmed.trim_start_matches('/');
    let mut segments: Vec<&str> = Vec::new();
    for seg in relative.split('/') {
        match seg {
            "" | "." => continue,
            ".." => {
                return Err(
                    "DOCX relationship target contains disallowed '..' traversal.".to_string(),
                );
            }
            part => segments.push(part),
        }
    }
    if segments.is_empty() {
        return Err("DOCX officeDocument relationship target is empty.".to_string());
    }
    Ok(segments.join("/"))
}

fn resolve_docx_main_part_from_rels(rels_xml: &str) -> Result<String, String> {
    let mut reader = Reader::from_str(rels_xml);
    loop {
        match reader.read_event() {
            Ok(Event::Empty(ref e)) | Ok(Event::Start(ref e))
                if e.local_name().as_ref() == b"Relationship" =>
            {
                let mut rel_type: Option<String> = None;
                let mut target: Option<String> = None;
                let mut target_mode: Option<String> = None;
                for attr_res in e.attributes().with_checks(false) {
                    let attr = attr_res
                        .map_err(|err| format!("Invalid DOCX _rels/.rels attribute: {err}"))?;
                    match attr.key.local_name().as_ref() {
                        b"Type" => {
                            rel_type = Some(
                                attr.unescape_value()
                                    .map_err(|err| {
                                        format!("Invalid DOCX Relationship Type: {err}")
                                    })?
                                    .into_owned(),
                            );
                        }
                        b"Target" => {
                            target = Some(
                                attr.unescape_value()
                                    .map_err(|err| {
                                        format!("Invalid DOCX Relationship Target: {err}")
                                    })?
                                    .into_owned(),
                            );
                        }
                        b"TargetMode" => {
                            target_mode = Some(
                                attr.unescape_value()
                                    .map_err(|err| {
                                        format!("Invalid DOCX Relationship TargetMode: {err}")
                                    })?
                                    .into_owned(),
                            );
                        }
                        _ => {}
                    }
                }
                if target_mode
                    .as_deref()
                    .is_some_and(|m| m.trim().eq_ignore_ascii_case("external"))
                {
                    continue;
                }
                if let (Some(t), Some(tgt)) = (rel_type, target) {
                    if t.trim().ends_with("/officeDocument") {
                        return normalize_docx_rel_target(&tgt);
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("Invalid DOCX _rels/.rels XML: {e}")),
            _ => {}
        }
    }
    Err("Missing word/document.xml and no officeDocument relationship in _rels/.rels.".to_string())
}

fn read_docx_zip_entry_bounded(
    entry: impl Read,
    entry_name: &str,
    max_bytes: u64,
    oversized_message: &str,
) -> Result<String, String> {
    let mut raw_bytes = Vec::new();
    entry
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut raw_bytes)
        .map_err(|e| format!("Failed to read {entry_name}: {e}"))?;
    if raw_bytes.len() as u64 > max_bytes {
        return Err(oversized_message.to_string());
    }
    String::from_utf8(raw_bytes).map_err(|e| format!("Failed to decode {entry_name} as UTF-8: {e}"))
}

fn extract_docx_document_xml_from_bytes(bytes: Vec<u8>) -> Result<String, String> {
    let cursor = Cursor::new(bytes);
    let mut archive =
        ZipArchive::new(cursor).map_err(|e| format!("Failed to open DOCX archive: {e}"))?;

    let default_doc_result: Option<Result<String, String>> = {
        match archive.by_name("word/document.xml") {
            Ok(doc_entry) => Some(read_docx_zip_entry_bounded(
                doc_entry,
                "word/document.xml",
                MAX_DOCX_XML_BYTES,
                "DOCX belgesinin açılmış XML boyutu 20 MB güvenlik sınırını aşıyor.",
            )),
            Err(zip::result::ZipError::FileNotFound) => None,
            Err(e) => Some(Err(format!(
                "Failed to read word/document.xml in DOCX archive: {e}"
            ))),
        }
    };
    if let Some(result) = default_doc_result {
        return result;
    }

    let rels_xml = {
        let rels_entry = archive.by_name("_rels/.rels").map_err(|e| {
            format!("Missing word/document.xml in DOCX archive (and missing _rels/.rels: {e})")
        })?;
        read_docx_zip_entry_bounded(
            rels_entry,
            "_rels/.rels",
            MAX_DOCX_RELS_BYTES,
            "DOCX ilişki dosyası (_rels/.rels) 1 MB güvenlik sınırını aşıyor.",
        )?
    };

    let target_path = resolve_docx_main_part_from_rels(&rels_xml)?;
    let doc_entry = archive
        .by_name(&target_path)
        .map_err(|e| format!("Missing {target_path} in DOCX archive: {e}"))?;
    read_docx_zip_entry_bounded(
        doc_entry,
        &target_path,
        MAX_DOCX_XML_BYTES,
        "DOCX belgesinin açılmış XML boyutu 20 MB güvenlik sınırını aşıyor.",
    )
}

fn parse_docx_xml(xml: &str) -> Result<Vec<String>, String> {
    let mut reader = Reader::from_str(xml);
    let mut paragraphs = Vec::new();
    let mut current = String::new();
    let mut in_paragraph_depth: usize = 0;
    let mut fallback_depth: usize = 0;
    let mut in_text = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                if e.local_name().as_ref() == b"Fallback" {
                    fallback_depth += 1;
                    continue;
                }
                if fallback_depth > 0 {
                    continue;
                }
                match e.local_name().as_ref() {
                    b"p" => {
                        if in_paragraph_depth > 0 {
                            flush_paragraph(&mut current, &mut paragraphs);
                        }
                        in_paragraph_depth += 1;
                    }
                    b"t" if in_paragraph_depth > 0 => {
                        in_text = true;
                    }
                    b"br" | b"cr" if in_paragraph_depth > 0 => {
                        current.push('\n');
                    }
                    b"tab" if in_paragraph_depth > 0 => {
                        current.push('\t');
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                if fallback_depth > 0 {
                    continue;
                }
                if in_paragraph_depth > 0 {
                    match e.local_name().as_ref() {
                        b"br" | b"cr" => current.push('\n'),
                        b"tab" => current.push('\t'),
                        _ => {}
                    }
                }
            }
            Ok(Event::Text(e)) => {
                if fallback_depth == 0 && in_paragraph_depth > 0 && in_text {
                    let unescaped = e
                        .unescape()
                        .map_err(|err| format!("Failed to decode DOCX XML text: {err}"))?;
                    current.push_str(&unescaped);
                }
            }
            Ok(Event::CData(e)) => {
                if fallback_depth == 0 && in_paragraph_depth > 0 && in_text {
                    current.push_str(&String::from_utf8_lossy(e.as_ref()));
                }
            }
            Ok(Event::End(e)) => {
                if e.local_name().as_ref() == b"Fallback" {
                    fallback_depth = fallback_depth.saturating_sub(1);
                    continue;
                }
                if fallback_depth > 0 {
                    continue;
                }
                match e.local_name().as_ref() {
                    b"t" => {
                        in_text = false;
                    }
                    b"p" => {
                        flush_paragraph(&mut current, &mut paragraphs);
                        in_paragraph_depth = in_paragraph_depth.saturating_sub(1);
                        in_text = false;
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("Invalid DOCX XML: {e}")),
            _ => {}
        }
    }

    flush_paragraph(&mut current, &mut paragraphs);
    Ok(paragraphs)
}

fn flush_paragraph(current: &mut String, paragraphs: &mut Vec<String>) {
    let trimmed = current.trim();
    if !trimmed.is_empty() {
        paragraphs.push(trimmed.to_string());
    }
    current.clear();
}

fn is_pdf_whitespace(b: u8) -> bool {
    matches!(b, 0x00 | b'\t' | b'\n' | 0x0c | b'\r' | b' ')
}

fn is_pdf_delimiter(b: u8) -> bool {
    matches!(
        b,
        b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
    )
}

fn is_pdf_delimiter_or_whitespace(b: u8) -> bool {
    is_pdf_whitespace(b) || is_pdf_delimiter(b)
}

fn skip_pdf_ws_and_comments(bytes: &[u8], mut idx: usize) -> usize {
    while idx < bytes.len() {
        if is_pdf_whitespace(bytes[idx]) {
            idx += 1;
        } else if bytes[idx] == b'%' {
            idx += 1;
            while idx < bytes.len() && bytes[idx] != b'\n' && bytes[idx] != b'\r' {
                idx += 1;
            }
        } else {
            break;
        }
    }
    idx
}

enum PdfIntToken {
    Value(i64, usize),
    Overflow(usize),
}

fn parse_pdf_int_token(bytes: &[u8], start: usize) -> Option<PdfIntToken> {
    if start >= bytes.len() {
        return None;
    }
    let mut idx = start;
    let negative = match bytes[idx] {
        b'-' => {
            idx += 1;
            true
        }
        b'+' => {
            idx += 1;
            false
        }
        _ => false,
    };
    let digits_start = idx;
    let mut val: u64 = 0;
    let mut overflowed = false;
    while idx < bytes.len() && bytes[idx].is_ascii_digit() {
        let d = (bytes[idx] - b'0') as u64;
        if let Some(next) = val.checked_mul(10).and_then(|v| v.checked_add(d)) {
            val = next;
        } else {
            overflowed = true;
        }
        idx += 1;
    }
    if idx == digits_start {
        return None;
    }
    if idx < bytes.len() && !is_pdf_delimiter_or_whitespace(bytes[idx]) {
        return None;
    }
    if overflowed {
        return Some(PdfIntToken::Overflow(idx));
    }
    if negative {
        let signed = i64::try_from(val).ok().and_then(|v| v.checked_neg());
        match signed {
            Some(v) => Some(PdfIntToken::Value(v, idx)),
            None => Some(PdfIntToken::Overflow(idx)),
        }
    } else {
        match i64::try_from(val) {
            Ok(v) => Some(PdfIntToken::Value(v, idx)),
            Err(_) => Some(PdfIntToken::Overflow(idx)),
        }
    }
}

fn is_indirect_ref_tail(bytes: &[u8], after_first_int: usize) -> bool {
    let gen_start = skip_pdf_ws_and_comments(bytes, after_first_int);
    let mut idx = gen_start;
    while idx < bytes.len() && bytes[idx].is_ascii_digit() {
        idx += 1;
    }
    if idx == gen_start || (idx < bytes.len() && !is_pdf_delimiter_or_whitespace(bytes[idx])) {
        return false;
    }
    let r_pos = skip_pdf_ws_and_comments(bytes, idx);
    r_pos < bytes.len()
        && bytes[r_pos] == b'R'
        && (r_pos + 1 == bytes.len() || is_pdf_delimiter_or_whitespace(bytes[r_pos + 1]))
}

fn is_indirect_obj_header_at(bytes: &[u8], obj_pos: usize) -> bool {
    if obj_pos + 3 > bytes.len() || !bytes[obj_pos..].starts_with(b"obj") {
        return false;
    }
    if obj_pos + 3 < bytes.len() && !is_pdf_delimiter_or_whitespace(bytes[obj_pos + 3]) {
        return false;
    }
    let mut j = obj_pos;
    if j == 0 || !is_pdf_whitespace(bytes[j - 1]) {
        return false;
    }
    while j > 0 && is_pdf_whitespace(bytes[j - 1]) {
        j -= 1;
    }
    let gen_end = j;
    while j > 0 && bytes[j - 1].is_ascii_digit() {
        j -= 1;
    }
    if j == gen_end || j == 0 || !is_pdf_whitespace(bytes[j - 1]) {
        return false;
    }
    while j > 0 && is_pdf_whitespace(bytes[j - 1]) {
        j -= 1;
    }
    let obj_num_end = j;
    while j > 0 && bytes[j - 1].is_ascii_digit() {
        j -= 1;
    }
    if j == obj_num_end {
        return false;
    }
    j == 0 || is_pdf_delimiter_or_whitespace(bytes[j - 1])
}

fn find_dict_scan_boundary(bytes: &[u8], window_start: usize, pos: usize) -> usize {
    let mut k = pos;
    while k > window_start {
        k -= 1;
        if k + 3 <= pos && is_indirect_obj_header_at(bytes, k) {
            return k + 3;
        }
        if k + 9 <= pos
            && bytes[k..].starts_with(b"endstream")
            && (k + 9 == bytes.len() || is_pdf_delimiter_or_whitespace(bytes[k + 9]))
        {
            return k + 9;
        }
        if k + 6 <= pos
            && bytes[k..].starts_with(b"endobj")
            && (k == 0 || is_pdf_delimiter_or_whitespace(bytes[k - 1]))
            && (k + 6 == bytes.len() || is_pdf_delimiter_or_whitespace(bytes[k + 6]))
        {
            return k + 6;
        }
    }
    window_start
}

fn find_endstream_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut p = start;
    while p + 9 <= bytes.len() {
        if bytes[p..].starts_with(b"endstream")
            && (p + 9 == bytes.len() || is_pdf_delimiter_or_whitespace(bytes[p + 9]))
        {
            return Some(p + 9);
        }
        p += 1;
    }
    None
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

struct DecodedPdfName {
    buf: [u8; 32],
    len: usize,
    overflowed: bool,
    end: usize,
}

impl DecodedPdfName {
    fn as_bytes(&self) -> Option<&[u8]> {
        if self.overflowed {
            None
        } else {
            Some(&self.buf[..self.len])
        }
    }
}

fn parse_pdf_name_decoded(bytes: &[u8], slash_pos: usize) -> Option<DecodedPdfName> {
    if slash_pos >= bytes.len() || bytes[slash_pos] != b'/' {
        return None;
    }
    let mut buf = [0u8; 32];
    let mut len = 0usize;
    let mut overflowed = false;
    let mut idx = slash_pos + 1;

    while idx < bytes.len() && !is_pdf_delimiter_or_whitespace(bytes[idx]) {
        let decoded_byte = if bytes[idx] == b'#' && idx + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[idx + 1]), hex_nibble(bytes[idx + 2])) {
                idx += 3;
                (hi << 4) | lo
            } else {
                idx += 1;
                b'#'
            }
        } else {
            let b = bytes[idx];
            idx += 1;
            b
        };

        if !overflowed {
            if len < buf.len() {
                buf[len] = decoded_byte;
                len += 1;
            } else {
                overflowed = true;
            }
        }
    }

    Some(DecodedPdfName {
        buf,
        len,
        overflowed,
        end: idx,
    })
}

fn skip_pdf_literal_string_bounded(bytes: &[u8], open_paren_pos: usize) -> Result<usize, String> {
    let mut idx = open_paren_pos + 1;
    let content_start = idx;
    let mut paren_depth: usize = 1;

    while idx < bytes.len() && paren_depth > 0 {
        match bytes[idx] {
            b'\\' => {
                idx = (idx + 2).min(bytes.len());
            }
            b'(' => {
                paren_depth += 1;
                idx += 1;
            }
            b')' => {
                paren_depth -= 1;
                idx += 1;
            }
            _ => {
                idx += 1;
            }
        }
        if paren_depth > 0 && idx.saturating_sub(content_start) > MAX_PDF_LITERAL_STRING_BYTES {
            return Err(
                "PDF dosyası bozuk veya aşırı uzun dizge (literal string) içeriyor.".to_string(),
            );
        }
    }

    if paren_depth > 0 {
        return Err("PDF dosyası bozuk; kapatılmamış dizge (literal string) içeriyor.".to_string());
    }

    Ok(idx)
}

fn extract_enclosing_dict(bytes: &[u8], pos: usize) -> Option<&[u8]> {
    const MAX_DICT_SCAN_BYTES: usize = 262_144;
    let window_start = pos.saturating_sub(MAX_DICT_SCAN_BYTES);
    let scan_start = find_dict_scan_boundary(bytes, window_start, pos);
    let scan_end = bytes.len().min(pos.saturating_add(MAX_DICT_SCAN_BYTES));

    let mut stack: Vec<usize> = Vec::new();
    let mut dict_start: Option<usize> = None;
    let mut k = scan_start;

    while k < scan_end {
        if dict_start.is_none() && k >= pos {
            dict_start = stack.pop();
            dict_start?;
            stack.clear();
        }

        match bytes[k] {
            b'%' => {
                k += 1;
                while k < scan_end && bytes[k] != b'\n' && bytes[k] != b'\r' {
                    k += 1;
                }
            }
            b'(' => {
                let Ok(next_k) = skip_pdf_literal_string_bounded(&bytes[..scan_end], k) else {
                    return None;
                };
                k = next_k;
            }
            b'<' if k + 1 < scan_end && bytes[k + 1] == b'<' => {
                stack.push(k);
                k += 2;
            }
            b'>' if k + 1 < scan_end && bytes[k + 1] == b'>' => {
                if let Some(start_idx) = dict_start {
                    if stack.is_empty() {
                        return Some(&bytes[start_idx..=k + 1]);
                    }
                    stack.pop();
                } else {
                    let _ = stack.pop();
                }
                k += 2;
            }
            _ => {
                k += 1;
            }
        }
    }

    None
}

fn check_pages_dict_count(dict: &[u8]) -> Result<(), String> {
    let mut i = 0;
    while i < dict.len() {
        match dict[i] {
            b'%' => {
                i += 1;
                while i < dict.len() && dict[i] != b'\n' && dict[i] != b'\r' {
                    i += 1;
                }
            }
            b'(' => {
                i = skip_pdf_literal_string_bounded(dict, i)?;
            }
            b'/' => {
                let Some(name) = parse_pdf_name_decoded(dict, i) else {
                    i += 1;
                    continue;
                };
                if name.as_bytes() == Some(b"Count") {
                    let j = skip_pdf_ws_and_comments(dict, name.end);
                    if let Some(tok) = parse_pdf_int_token(dict, j) {
                        match tok {
                            PdfIntToken::Value(count, after) => {
                                if !is_indirect_ref_tail(dict, after)
                                    && usize::try_from(count).map_or(true, |c| c > MAX_PDF_PAGES)
                                {
                                    return Err(format!(
                                        "PDF sayfası güvenlik sınırını ({MAX_PDF_PAGES} sayfa) aşıyor; lütfen daha kısa bir belge seçin."
                                    ));
                                }
                            }
                            PdfIntToken::Overflow(after) => {
                                if !is_indirect_ref_tail(dict, after) {
                                    return Err(format!(
                                        "PDF sayfası güvenlik sınırını ({MAX_PDF_PAGES} sayfa) aşıyor; lütfen daha kısa bir belge seçin."
                                    ));
                                }
                            }
                        }
                    }
                }
                i = name.end;
            }
            _ => {
                i += 1;
            }
        }
    }
    Ok(())
}

fn check_objstm_dict(dict: &[u8], total_objstm_objects: &mut usize) -> Result<(), String> {
    let mut i = 0;
    while i < dict.len() {
        match dict[i] {
            b'%' => {
                i += 1;
                while i < dict.len() && dict[i] != b'\n' && dict[i] != b'\r' {
                    i += 1;
                }
            }
            b'(' => {
                i = skip_pdf_literal_string_bounded(dict, i)?;
            }
            b'/' => {
                let Some(name) = parse_pdf_name_decoded(dict, i) else {
                    i += 1;
                    continue;
                };
                if name.as_bytes() == Some(b"N") {
                    let j = skip_pdf_ws_and_comments(dict, name.end);
                    if let Some(tok) = parse_pdf_int_token(dict, j) {
                        match tok {
                            PdfIntToken::Value(n, after) => {
                                if !is_indirect_ref_tail(dict, after) {
                                    let Ok(count) = usize::try_from(n) else {
                                        return Err(
                                            "PDF nesne akışı (ObjStm) geçersiz nesne sayısı içeriyor."
                                                .to_string(),
                                        );
                                    };
                                    *total_objstm_objects =
                                        total_objstm_objects.saturating_add(count);
                                    if count > MAX_PDF_OBJSTM_OBJECTS
                                        || *total_objstm_objects > MAX_PDF_OBJSTM_OBJECTS
                                    {
                                        return Err(
                                            "PDF nesne akışı (ObjStm) güvenlik sınırını aşıyor."
                                                .to_string(),
                                        );
                                    }
                                }
                            }
                            PdfIntToken::Overflow(after) => {
                                if !is_indirect_ref_tail(dict, after) {
                                    return Err(
                                        "PDF nesne akışı (ObjStm) güvenlik sınırını aşıyor."
                                            .to_string(),
                                    );
                                }
                            }
                        }
                    }
                }
                i = name.end;
            }
            _ => {
                i += 1;
            }
        }
    }
    Ok(())
}

fn prevalidate_pdf_header(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("PDF dosyası boş veya geçersiz.".to_string());
    }

    let header_window = &bytes[..bytes.len().min(1024)];
    if !header_window.windows(5).any(|w| w == b"%PDF-") {
        return Err("PDF dosyası okunamadı; geçerli bir PDF başlığı bulunamadı.".to_string());
    }

    Ok(())
}

fn prevalidate_pdf_bytes(bytes: &[u8]) -> Result<(), String> {
    prevalidate_pdf_header(bytes)?;

    let mut page_count: usize = 0;
    let mut pages_nodes: usize = 0;
    let mut stream_count: usize = 0;
    let mut obj_stm_count: usize = 0;
    let mut total_objstm_objects: usize = 0;
    let mut total_declared_stream_bytes: usize = 0;
    let max_cumulative_stream_bytes = bytes.len().saturating_mul(2).saturating_add(65_536);

    let mut i: usize = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                i += 1;
                while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                    i += 1;
                }
            }
            b'(' => {
                i = skip_pdf_literal_string_bounded(bytes, i)?;
            }
            b'/' => {
                let Some(name) = parse_pdf_name_decoded(bytes, i) else {
                    i += 1;
                    continue;
                };
                match name.as_bytes() {
                    Some(b"Type") => {
                        let j = skip_pdf_ws_and_comments(bytes, name.end);
                        if let Some(type_val) = parse_pdf_name_decoded(bytes, j) {
                            match type_val.as_bytes() {
                                Some(b"Pages") => {
                                    pages_nodes += 1;
                                    if pages_nodes > MAX_PDF_PAGES_NODES {
                                        return Err(format!(
                                            "PDF sayfa ağacı güvenlik sınırını ({MAX_PDF_PAGES_NODES} düğüm) aşıyor."
                                        ));
                                    }
                                    let dict =
                                        extract_enclosing_dict(bytes, i).ok_or_else(|| {
                                            "PDF sayfa ağacı sözlüğü okunamadı veya aşırı büyük."
                                                .to_string()
                                        })?;
                                    check_pages_dict_count(dict)?;
                                    i = type_val.end;
                                    continue;
                                }
                                Some(b"Page") => {
                                    page_count += 1;
                                    if page_count > MAX_PDF_PAGES {
                                        return Err(format!(
                                            "PDF sayfası güvenlik sınırını ({MAX_PDF_PAGES} sayfa) aşıyor; lütfen daha kısa bir belge seçin."
                                        ));
                                    }
                                    i = type_val.end;
                                    continue;
                                }
                                Some(b"ObjStm") => {
                                    obj_stm_count += 1;
                                    if obj_stm_count > MAX_PDF_OBJ_STREAMS {
                                        return Err(
                                            "PDF nesne akışı (ObjStm) güvenlik sınırını aşıyor."
                                                .to_string(),
                                        );
                                    }
                                    let dict =
                                        extract_enclosing_dict(bytes, i).ok_or_else(|| {
                                            "PDF nesne akışı sözlüğü okunamadı veya aşırı büyük."
                                                .to_string()
                                        })?;
                                    check_objstm_dict(dict, &mut total_objstm_objects)?;
                                    i = type_val.end;
                                    continue;
                                }
                                _ => {}
                            }
                        }
                        i = name.end;
                    }
                    Some(b"ObjStm") => {
                        obj_stm_count += 1;
                        if obj_stm_count > MAX_PDF_OBJ_STREAMS {
                            return Err(
                                "PDF nesne akışı (ObjStm) güvenlik sınırını aşıyor.".to_string()
                            );
                        }
                        if let Some(dict) = extract_enclosing_dict(bytes, i) {
                            check_objstm_dict(dict, &mut total_objstm_objects)?;
                        }
                        i = name.end;
                    }
                    Some(b"Length") => {
                        let j = skip_pdf_ws_and_comments(bytes, name.end);
                        if let Some(tok) = parse_pdf_int_token(bytes, j) {
                            match tok {
                                PdfIntToken::Value(val, after) => {
                                    if !is_indirect_ref_tail(bytes, after) {
                                        let Ok(len) = usize::try_from(val) else {
                                            return Err(
                                                "PDF dosyası geçersiz akış uzunluğu içeriyor."
                                                    .to_string(),
                                            );
                                        };
                                        if len > bytes.len() {
                                            return Err(
                                                "PDF dosyası geçersiz akış uzunluğu içeriyor."
                                                    .to_string(),
                                            );
                                        }
                                        total_declared_stream_bytes =
                                            total_declared_stream_bytes.saturating_add(len);
                                        if total_declared_stream_bytes > max_cumulative_stream_bytes
                                        {
                                            return Err("PDF dosyası aşırı akış boyutu içeriyor."
                                                .to_string());
                                        }
                                    }
                                    i = after;
                                }
                                PdfIntToken::Overflow(after) => {
                                    if !is_indirect_ref_tail(bytes, after) {
                                        return Err("PDF dosyası geçersiz akış uzunluğu içeriyor."
                                            .to_string());
                                    }
                                    i = after;
                                }
                            }
                        } else {
                            i = name.end;
                        }
                    }
                    Some(b"Filter") => {
                        let j = skip_pdf_ws_and_comments(bytes, name.end);
                        if j < bytes.len() && bytes[j] == b'[' {
                            let limit = bytes
                                .len()
                                .min(j.saturating_add(MAX_PDF_FILTER_ARRAY_SCAN_BYTES));
                            let mut k = j + 1;
                            let mut filters: usize = 0;
                            while k < limit && bytes[k] != b']' {
                                if bytes[k] == b'%' {
                                    k += 1;
                                    while k < limit && bytes[k] != b'\n' && bytes[k] != b'\r' {
                                        k += 1;
                                    }
                                } else if bytes[k] == b'/' {
                                    filters += 1;
                                    if filters > MAX_PDF_FILTER_CHAIN {
                                        return Err(
                                            "PDF dosyası aşırı sıkıştırma filtresi zinciri içeriyor."
                                                .to_string(),
                                        );
                                    }
                                    if let Some(fname) = parse_pdf_name_decoded(bytes, k) {
                                        k = fname.end;
                                    } else {
                                        k += 1;
                                    }
                                } else {
                                    k += 1;
                                }
                            }
                            if k >= bytes.len() || bytes[k] != b']' {
                                return Err(
                                    "PDF dosyası bozuk veya aşırı uzun filtre dizisi içeriyor."
                                        .to_string(),
                                );
                            }
                            i = k + 1;
                        } else {
                            i = name.end;
                        }
                    }
                    _ => {
                        i = name.end;
                    }
                }
            }
            b's' => {
                if bytes[i..].starts_with(b"stream")
                    && (i == 0 || is_pdf_delimiter_or_whitespace(bytes[i - 1]))
                {
                    let mut after = i + 6;
                    while after < bytes.len() && matches!(bytes[after], b' ' | b'\t') {
                        after += 1;
                    }
                    let payload_start = if after < bytes.len() && bytes[after] == b'\n' {
                        Some(after + 1)
                    } else if after + 1 < bytes.len()
                        && bytes[after] == b'\r'
                        && bytes[after + 1] == b'\n'
                    {
                        Some(after + 2)
                    } else {
                        None
                    };
                    if let Some(start) = payload_start {
                        stream_count += 1;
                        if stream_count > MAX_PDF_STREAMS {
                            return Err("PDF dosyası güvenlik sınırını aşan sayıda akış içeriyor."
                                .to_string());
                        }
                        let Some(end_pos) = find_endstream_end(bytes, start) else {
                            return Err(
                                "PDF dosyası bozuk; sonlandırılmamış akış (stream) içeriyor."
                                    .to_string(),
                            );
                        };
                        i = end_pos;
                        continue;
                    }
                }
                i += 1;
            }
            _ => {
                i += 1;
            }
        }
    }

    Ok(())
}

fn extract_pdf_paragraphs_from_bytes(bytes: &[u8]) -> Result<Vec<String>, String> {
    prevalidate_pdf_bytes(bytes)?;

    let extracted = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        pdf_extract::extract_text_from_mem_by_pages(bytes)
    }))
    .map_err(|_| {
        "PDF dosyası okunamadı; bozuk veya desteklenmeyen bir PDF olabilir.".to_string()
    })?;

    let pages = match extracted {
        Ok(pages) => pages,
        Err(pdf_extract::OutputError::PdfError(pdf_extract::Error::Decryption(_))) => {
            return Err(
                "PDF şifreli olduğu için metin çıkarılamadı; lütfen şifresiz bir PDF seçin."
                    .to_string(),
            );
        }
        Err(pdf_extract::OutputError::IoError(e)) => {
            return Err(format!("PDF dosyası okunamadı: {e}"));
        }
        Err(pdf_extract::OutputError::PdfError(e)) => {
            let lower = e.to_string().to_ascii_lowercase();
            if lower.contains("encrypt") || lower.contains("decrypt") || lower.contains("password")
            {
                return Err(
                    "PDF şifreli olduğu için metin çıkarılamadı; lütfen şifresiz bir PDF seçin."
                        .to_string(),
                );
            }
            return Err(
                "PDF dosyası okunamadı; bozuk, şifreli veya geçersiz bir PDF olabilir.".to_string(),
            );
        }
        Err(pdf_extract::OutputError::FormatError(_)) => {
            return Err("PDF metni biçimlendirilemedi.".to_string());
        }
    };

    if pages.len() > MAX_PDF_PAGES {
        return Err(format!(
            "PDF sayfası güvenlik sınırını ({MAX_PDF_PAGES} sayfa) aşıyor; lütfen daha kısa bir belge seçin."
        ));
    }

    let mut total_bytes = 0usize;
    let mut paragraphs = Vec::new();
    for page in &pages {
        for para in parse_pdf_page_paragraphs(page) {
            total_bytes = total_bytes.saturating_add(para.len());
            if total_bytes > MAX_PDF_TEXT_BYTES {
                return Err(
                    "PDF'ten çıkarılan metin 2 MB güvenlik sınırını aşıyor; lütfen daha kısa bir belge seçin."
                        .to_string(),
                );
            }
            paragraphs.push(para);
        }
    }

    if paragraphs.is_empty() {
        return Err(
            "PDF'ten metin çıkarılamadı; taranmış (görsel) veya şifreli bir PDF olabilir."
                .to_string(),
        );
    }

    Ok(paragraphs)
}

fn run_pdf_worker_io<R: Read, W: Write>(reader: R, mut writer: W) -> i32 {
    let mut bytes = Vec::new();
    let response = match reader
        .take(MAX_SOURCE_FILE_BYTES.saturating_add(1))
        .read_to_end(&mut bytes)
    {
        Err(e) => PdfWorkerResponse::Err(format!("PDF verisi okunamadı: {e}")),
        Ok(_) if bytes.len() as u64 > MAX_SOURCE_FILE_BYTES => PdfWorkerResponse::Err(
            "Dosya boyutu 25 MB sınırını aşıyor; lütfen daha küçük bir belge seçin.".to_string(),
        ),
        Ok(_) => match extract_pdf_paragraphs_from_bytes(&bytes) {
            Ok(paragraphs) => PdfWorkerResponse::Ok(paragraphs),
            Err(err) => PdfWorkerResponse::Err(err),
        },
    };

    let Ok(json) = serde_json::to_vec(&response) else {
        return 1;
    };
    if writer.write_all(&json).is_err() || writer.flush().is_err() {
        return 1;
    }
    0
}

#[cfg(windows)]
mod windows_job {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    #[repr(C)]
    pub(super) struct JobObjectBasicLimitInformation {
        pub per_process_user_time_limit: i64,
        pub per_job_user_time_limit: i64,
        pub limit_flags: u32,
        pub minimum_working_set_size: usize,
        pub maximum_working_set_size: usize,
        pub active_process_limit: u32,
        pub affinity: usize,
        pub priority_class: u32,
        pub scheduling_class: u32,
    }

    #[repr(C)]
    pub(super) struct IoCounters {
        pub read_operation_count: u64,
        pub write_operation_count: u64,
        pub other_operation_count: u64,
        pub read_transfer_count: u64,
        pub write_transfer_count: u64,
        pub other_transfer_count: u64,
    }

    #[repr(C)]
    pub(super) struct JobObjectExtendedLimitInformation {
        pub basic_limit_information: JobObjectBasicLimitInformation,
        pub io_info: IoCounters,
        pub process_memory_limit: usize,
        pub job_memory_limit: usize,
        pub peak_process_memory_used: usize,
        pub peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(lp_job_attributes: *const c_void, lp_name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            h_job: *mut c_void,
            job_object_information_class: u32,
            lp_job_object_information: *const c_void,
            cb_job_object_information_length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(h_job: *mut c_void, h_process: *mut c_void) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
    const JOB_OBJECT_LIMIT_ACTIVE_PROCESS: u32 = 0x0000_0008;
    const JOB_OBJECT_LIMIT_PROCESS_MEMORY: u32 = 0x0000_0100;
    const JOB_OBJECT_LIMIT_JOB_MEMORY: u32 = 0x0000_0200;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

    pub(super) struct JobGuard {
        handle: *mut c_void,
    }

    impl JobGuard {
        pub(super) fn new(memory_limit_bytes: usize) -> Result<Self, String> {
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err("PDF ayrıştırma güvenlik sınırı oluşturulamadı.".to_string());
            }
            let guard = Self { handle };

            let info = JobObjectExtendedLimitInformation {
                basic_limit_information: JobObjectBasicLimitInformation {
                    per_process_user_time_limit: 0,
                    per_job_user_time_limit: 0,
                    limit_flags: JOB_OBJECT_LIMIT_ACTIVE_PROCESS
                        | JOB_OBJECT_LIMIT_PROCESS_MEMORY
                        | JOB_OBJECT_LIMIT_JOB_MEMORY
                        | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                    minimum_working_set_size: 0,
                    maximum_working_set_size: 0,
                    active_process_limit: 1,
                    affinity: 0,
                    priority_class: 0,
                    scheduling_class: 0,
                },
                io_info: IoCounters {
                    read_operation_count: 0,
                    write_operation_count: 0,
                    other_operation_count: 0,
                    read_transfer_count: 0,
                    write_transfer_count: 0,
                    other_transfer_count: 0,
                },
                process_memory_limit: memory_limit_bytes,
                job_memory_limit: memory_limit_bytes,
                peak_process_memory_used: 0,
                peak_job_memory_used: 0,
            };

            let ok = unsafe {
                SetInformationJobObject(
                    guard.handle,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                    (&info as *const JobObjectExtendedLimitInformation).cast(),
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                )
            };
            if ok == 0 {
                return Err("PDF ayrıştırma bellek sınırı ayarlanamadı.".to_string());
            }

            Ok(guard)
        }

        pub(super) fn assign_child(&self, child: &mut Child) -> Result<(), String> {
            let ok = unsafe { AssignProcessToJobObject(self.handle, child.as_raw_handle()) };
            if ok != 0 {
                return Ok(());
            }
            if matches!(child.try_wait(), Ok(Some(_))) {
                return Ok(());
            }
            let _ = child.kill();
            let _ = child.wait();
            Err("PDF ayrıştırma işlemi bellek sınırına atanamadı.".to_string())
        }
    }

    impl Drop for JobGuard {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    let _ = CloseHandle(self.handle);
                }
            }
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
fn exceeds_pdf_worker_memory_limit(
    phys_footprint: u64,
    resident_size: u64,
    limit_bytes: usize,
) -> bool {
    let limit = limit_bytes as u64;
    phys_footprint.max(resident_size) > limit
}

#[cfg(any(target_os = "linux", test))]
fn parse_linux_proc_status_memory_bytes(status: &str) -> Option<(u64, u64)> {
    let mut vm_rss_kb: Option<u64> = None;
    let mut rss_anon_kb: Option<u64> = None;
    let mut vm_swap_kb: Option<u64> = None;

    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            vm_rss_kb = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok());
        } else if let Some(rest) = line.strip_prefix("RssAnon:") {
            rss_anon_kb = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok());
        } else if let Some(rest) = line.strip_prefix("VmSwap:") {
            vm_swap_kb = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok());
        }
    }

    if vm_rss_kb.is_none() && rss_anon_kb.is_none() {
        return None;
    }

    let swap_kb = vm_swap_kb.unwrap_or(0);
    let anon_plus_swap_bytes = rss_anon_kb
        .unwrap_or(0)
        .saturating_add(swap_kb)
        .saturating_mul(1024);
    let resident_plus_swap_bytes = vm_rss_kb
        .unwrap_or(0)
        .saturating_add(swap_kb)
        .saturating_mul(1024);
    Some((anon_plus_swap_bytes, resident_plus_swap_bytes))
}

#[cfg(target_os = "linux")]
fn linux_pid_exceeds_pdf_memory_limit(pid: u32) -> bool {
    let path = format!("/proc/{pid}/status");
    let Ok(status) = std::fs::read_to_string(path) else {
        return false;
    };
    let Some((anon_bytes, resident_bytes)) = parse_linux_proc_status_memory_bytes(&status) else {
        return false;
    };
    exceeds_pdf_worker_memory_limit(anon_bytes, resident_bytes, PDF_WORKER_MEMORY_LIMIT_BYTES)
}

#[cfg(target_os = "macos")]
fn macos_pid_exceeds_pdf_memory_limit(pid: u32) -> bool {
    #[repr(C)]
    struct RusageInfoV0 {
        ri_uuid: [u8; 16],
        ri_user_time: u64,
        ri_system_time: u64,
        ri_pkg_idle_wkups: u64,
        ri_interrupt_wkups: u64,
        ri_pageins: u64,
        ri_wired_size: u64,
        ri_resident_size: u64,
        ri_phys_footprint: u64,
        ri_proc_start_abstime: u64,
        ri_proc_exit_abstime: u64,
    }

    extern "C" {
        fn proc_pid_rusage(pid: i32, flavor: i32, buffer: *mut RusageInfoV0) -> i32;
    }

    const RUSAGE_INFO_V0: i32 = 0;
    let Ok(pid_i32) = i32::try_from(pid) else {
        return false;
    };
    let mut info: RusageInfoV0 = unsafe { std::mem::zeroed() };
    let rc = unsafe { proc_pid_rusage(pid_i32, RUSAGE_INFO_V0, &mut info) };
    if rc != 0 {
        return false;
    }
    exceeds_pdf_worker_memory_limit(
        info.ri_phys_footprint,
        info.ri_resident_size,
        PDF_WORKER_MEMORY_LIMIT_BYTES,
    )
}

pub fn run_pdf_worker_from_stdin() -> i32 {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    run_pdf_worker_io(stdin.lock(), stdout.lock())
}

struct ChildGuard {
    child: std::process::Child,
    disarmed: bool,
}

impl ChildGuard {
    fn new(child: std::process::Child) -> Self {
        Self {
            child,
            disarmed: false,
        }
    }

    fn child_mut(&mut self) -> &mut std::process::Child {
        &mut self.child
    }

    fn disarm(&mut self) {
        self.disarmed = true;
    }

    fn kill_and_wait(&mut self) {
        if !self.disarmed {
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.disarmed = true;
        }
    }
}

impl Drop for ChildGuard {
    fn drop(&mut self) {
        self.kill_and_wait();
    }
}

fn run_pdf_worker_process(
    exe: &Path,
    args: &[&str],
    bytes: &[u8],
    timeout: Duration,
) -> Result<Vec<String>, String> {
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_clear()
        .current_dir(std::env::temp_dir());

    #[cfg(windows)]
    const ALLOWED_ENV_VARS: &[&str] = &[
        "SYSTEMROOT",
        "SystemDrive",
        "WINDIR",
        "TEMP",
        "TMP",
        "PATH",
        "ComSpec",
    ];
    #[cfg(unix)]
    const ALLOWED_ENV_VARS: &[&str] = &[
        "PATH",
        "TMPDIR",
        "LD_LIBRARY_PATH",
        "DYLD_LIBRARY_PATH",
        "DYLD_FALLBACK_LIBRARY_PATH",
        "LC_ALL",
        "LANG",
    ];
    #[cfg(any(windows, unix))]
    for var in ALLOWED_ENV_VARS {
        if let Some(val) = std::env::var_os(var) {
            cmd.env(var, val);
        }
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    #[cfg(windows)]
    let _job_guard = windows_job::JobGuard::new(PDF_WORKER_MEMORY_LIMIT_BYTES)?;

    let mut child_guard = ChildGuard::new(
        cmd.spawn()
            .map_err(|e| format!("PDF ayrıştırma işlemi başlatılamadı: {e}"))?,
    );

    #[cfg(windows)]
    _job_guard.assign_child(child_guard.child_mut())?;

    let child_stdin = child_guard.child_mut().stdin.take();
    let child_stdout = child_guard.child_mut().stdout.take();
    let child_stderr = child_guard.child_mut().stderr.take();

    let input_bytes = bytes.to_vec();
    let stdin_handle = std::thread::spawn(move || {
        if let Some(mut stdin) = child_stdin {
            let _ = stdin.write_all(&input_bytes);
            let _ = stdin.flush();
        }
    });

    let stdout_handle = std::thread::spawn(move || -> Result<(Vec<u8>, bool), std::io::Error> {
        let mut buf = Vec::new();
        if let Some(stdout) = child_stdout {
            let mut limited = stdout.take((MAX_PDF_WORKER_STDOUT_BYTES + 1) as u64);
            limited.read_to_end(&mut buf)?;
            drop(limited);
        }
        let overflowed = buf.len() > MAX_PDF_WORKER_STDOUT_BYTES;
        Ok((buf, overflowed))
    });

    let stderr_handle = std::thread::spawn(move || {
        if let Some(mut stderr) = child_stderr {
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        }
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child_guard.child_mut().try_wait() {
            Ok(Some(status)) => {
                child_guard.disarm();
                break status;
            }
            Ok(None) => {
                #[cfg(target_os = "macos")]
                if macos_pid_exceeds_pdf_memory_limit(child_guard.child_mut().id()) {
                    child_guard.kill_and_wait();
                    let _ = stdin_handle.join();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(
                        "PDF dosyası bellek sınırını aştı (olası sıkıştırma bombası).".to_string(),
                    );
                }
                #[cfg(target_os = "linux")]
                if linux_pid_exceeds_pdf_memory_limit(child_guard.child_mut().id()) {
                    child_guard.kill_and_wait();
                    let _ = stdin_handle.join();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(
                        "PDF dosyası bellek sınırını aştı (olası sıkıştırma bombası).".to_string(),
                    );
                }
                if Instant::now() >= deadline {
                    child_guard.kill_and_wait();
                    let _ = stdin_handle.join();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(
                        "Belge okuma zaman aşımına uğradı (20 sn); PDF dosyası çok karmaşık veya bozuk olabilir."
                            .to_string(),
                    );
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(_) => {
                child_guard.kill_and_wait();
                let _ = stdin_handle.join();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(PDF_ISOLATED_CRASH_ERROR.to_string());
            }
        }
    };

    let _ = stdin_handle.join();
    let _ = stderr_handle.join();
    let (stdout_bytes, overflowed) = stdout_handle
        .join()
        .map_err(|_| PDF_ISOLATED_CRASH_ERROR.to_string())?
        .map_err(|_| PDF_ISOLATED_CRASH_ERROR.to_string())?;

    if overflowed {
        return Err(
            "PDF'ten çıkarılan metin 2 MB güvenlik sınırını aşıyor; lütfen daha kısa bir belge seçin."
                .to_string(),
        );
    }

    if !status.success() {
        return Err(PDF_ISOLATED_CRASH_ERROR.to_string());
    }

    let parsed: PdfWorkerResponse =
        serde_json::from_slice(&stdout_bytes).map_err(|_| PDF_ISOLATED_CRASH_ERROR.to_string())?;

    match parsed {
        PdfWorkerResponse::Ok(paragraphs) => {
            let total_bytes: usize = paragraphs
                .iter()
                .fold(0usize, |acc, p| acc.saturating_add(p.len()));
            if total_bytes > MAX_PDF_TEXT_BYTES {
                return Err(
                    "PDF'ten çıkarılan metin 2 MB güvenlik sınırını aşıyor; lütfen daha kısa bir belge seçin."
                        .to_string(),
                );
            }
            if paragraphs.is_empty() {
                return Err(
                    "PDF'ten metin çıkarılamadı; taranmış (görsel) veya şifreli bir PDF olabilir."
                        .to_string(),
                );
            }
            Ok(paragraphs)
        }
        PdfWorkerResponse::Err(err) => Err(err),
    }
}

pub fn extract_pdf_paragraphs_isolated(
    bytes: &[u8],
    timeout: Duration,
) -> Result<Vec<String>, String> {
    if bytes.len() as u64 > MAX_SOURCE_FILE_BYTES {
        return Err(
            "Dosya boyutu 25 MB sınırını aşıyor; lütfen daha küçük bir belge seçin.".to_string(),
        );
    }
    prevalidate_pdf_header(bytes)?;
    let exe =
        std::env::current_exe().map_err(|e| format!("PDF ayrıştırma işlemi çözümlenemedi: {e}"))?;
    run_pdf_worker_process(&exe, &[PDF_WORKER_FLAG], bytes, timeout)
}

fn parse_pdf_page_paragraphs(raw: &str) -> Vec<String> {
    let cleaned = raw
        .strip_prefix('\u{feff}')
        .unwrap_or(raw)
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\u{000c}', "\n\n")
        .replace('\u{00a0}', " ")
        .replace(['\0', '\u{00ad}'], "");

    let mut paragraphs = Vec::new();
    let mut current_lines: Vec<String> = Vec::new();

    for line in cleaned.split('\n') {
        let collapsed = line.split_whitespace().collect::<Vec<_>>().join(" ");

        if collapsed.is_empty() {
            if !current_lines.is_empty() {
                paragraphs.push(current_lines.join(" "));
                current_lines.clear();
            }
        } else {
            current_lines.push(collapsed);
        }
    }

    if !current_lines.is_empty() {
        paragraphs.push(current_lines.join(" "));
    }

    paragraphs
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    #[test]
    fn parses_plain_text_with_bom_and_crlf() {
        let doc = parse_text_document(
            "Speech".to_string(),
            "\u{feff}First paragraph.\r\n\r\n   \r\nSecond paragraph here.\r\n",
        );

        assert_eq!(doc.title, "Speech");
        assert_eq!(
            doc.paragraphs,
            vec!["First paragraph.", "Second paragraph here."]
        );
        assert_eq!(doc.text, "First paragraph.\n\nSecond paragraph here.");
        assert_eq!(doc.word_count, 5);
    }

    #[test]
    fn reads_txt_file_and_strips_bom() {
        let dir = tempdir().unwrap();
        let file_path = dir.path().join("eu_plenary.txt");
        std::fs::write(&file_path, "\u{feff}Merhaba dünya.\n\nİkinci paragraf.").unwrap();

        let doc = read_source_document(&file_path).unwrap();
        assert_eq!(doc.title, "eu_plenary");
        assert_eq!(doc.paragraphs, vec!["Merhaba dünya.", "İkinci paragraf."]);
        assert_eq!(doc.word_count, 4);
    }

    #[test]
    fn reads_docx_paragraphs_runs_breaks_and_tabs() {
        let dir = tempdir().unwrap();
        let file_path = dir.path().join("briefing.docx");
        let file = File::create(&file_path).unwrap();
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default();

        let xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t xml:space="preserve">Hello </w:t></w:r>
      <w:r><w:t>Parliament &amp; Guests</w:t></w:r>
    </w:p>
    <w:p><w:r><w:t>   </w:t></w:r></w:p>
    <w:p>
      <w:r><w:t>Line 1</w:t><w:br/><w:t>Line 2</w:t><w:tab/><w:t>End</w:t></w:r>
    </w:p>
  </w:body>
</w:document>"#;

        zip.start_file("word/document.xml", options).unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
        zip.finish().unwrap();

        let doc = read_source_document(&file_path).unwrap();
        assert_eq!(doc.title, "briefing");
        assert_eq!(doc.paragraphs.len(), 2);
        assert_eq!(doc.paragraphs[0], "Hello Parliament & Guests");
        assert_eq!(doc.paragraphs[1], "Line 1\nLine 2\tEnd");
        assert_eq!(doc.word_count, 9);
    }

    #[test]
    fn rejects_unsupported_extension() {
        let dir = tempdir().unwrap();
        let file_path = dir.path().join("notes.rtf");
        std::fs::write(&file_path, "dummy").unwrap();

        let err = read_source_document(&file_path).unwrap_err();
        assert!(err.contains("Unsupported file format"));
    }

    fn encode_test_pdf_hex(text: &str) -> String {
        let mut out = String::from("<");
        for ch in text.chars() {
            let byte: u8 = match ch {
                ' '..='~' => ch as u8,
                'ç' => 0x80,
                'Ç' => 0x81,
                'ğ' => 0x82,
                'Ğ' => 0x83,
                'ı' => 0x84,
                'İ' => 0x85,
                'ö' => 0x86,
                'Ö' => 0x87,
                'ş' => 0x88,
                'Ş' => 0x89,
                'ü' => 0x8A,
                'Ü' => 0x8B,
                _ => b'?',
            };
            out.push_str(&format!("{byte:02X}"));
        }
        out.push('>');
        out
    }

    fn build_minimal_pdf(content_stream: &str) -> Vec<u8> {
        let cmap = concat!(
            "/CIDInit /ProcSet findresource begin\n",
            "12 dict begin\n",
            "begincmap\n",
            "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n",
            "/CMapName /TestUnicode def\n",
            "/CMapType 2 def\n",
            "1 begincodespacerange\n",
            "<00> <FF>\n",
            "endcodespacerange\n",
            "1 beginbfrange\n",
            "<20> <7E> <0020>\n",
            "endbfrange\n",
            "12 beginbfchar\n",
            "<80> <00E7>\n",
            "<81> <00C7>\n",
            "<82> <011F>\n",
            "<83> <011E>\n",
            "<84> <0131>\n",
            "<85> <0130>\n",
            "<86> <00F6>\n",
            "<87> <00D6>\n",
            "<88> <015F>\n",
            "<89> <015E>\n",
            "<8A> <00FC>\n",
            "<8B> <00DC>\n",
            "endbfchar\n",
            "endcmap\n",
            "CMapName currentdict /CMap defineresource pop\n",
            "end\n",
            "end\n",
        );

        let objects = [
            "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_string(),
            "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".to_string(),
            "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n".to_string(),
            "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>\nendobj\n".to_string(),
            format!(
                "5 0 obj\n<< /Length {} >>\nstream\n{}\nendstream\nendobj\n",
                content_stream.len(),
                content_stream
            ),
            format!(
                "6 0 obj\n<< /Length {} >>\nstream\n{}\nendstream\nendobj\n",
                cmap.len(),
                cmap
            ),
        ];

        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.4\n");

        let mut offsets = Vec::with_capacity(objects.len());
        for obj in &objects {
            offsets.push(pdf.len());
            pdf.extend_from_slice(obj.as_bytes());
        }

        let xref_offset = pdf.len();
        pdf.extend_from_slice(format!("xref\n0 {}\n", objects.len() + 1).as_bytes());
        pdf.extend_from_slice(b"0000000000 65535 f \n");
        for offset in offsets {
            pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
        }

        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
                objects.len() + 1,
                xref_offset
            )
            .as_bytes(),
        );

        pdf
    }

    #[test]
    fn reads_pdf_with_turkish_unicode_and_paragraphs() {
        let dir = tempdir().unwrap();
        let file_path = dir.path().join("konusma.pdf");

        let line1 = encode_test_pdf_hex("İstanbul zirvesi başladı.");
        let line2 = encode_test_pdf_hex("Çağdaş çözüm ve güneşli günler.");
        let content = format!("BT\n/F1 12 Tf\n72 720 Td\n{line1} Tj\n0 -36 Td\n{line2} Tj\nET");
        let bytes = build_minimal_pdf(&content);
        std::fs::write(&file_path, bytes).unwrap();

        let doc = read_source_document(&file_path).unwrap();
        assert_eq!(doc.title, "konusma");
        assert_eq!(
            doc.paragraphs,
            vec![
                "İstanbul zirvesi başladı.",
                "Çağdaş çözüm ve güneşli günler."
            ]
        );
        assert_eq!(
            doc.text,
            "İstanbul zirvesi başladı.\n\nÇağdaş çözüm ve güneşli günler."
        );
        assert_eq!(doc.word_count, 8);
    }

    #[test]
    fn rejects_empty_text_or_image_only_pdf() {
        let dir = tempdir().unwrap();
        let file_path = dir.path().join("scanned.pdf");

        let bytes = build_minimal_pdf("0 0 100 100 re f");
        std::fs::write(&file_path, bytes).unwrap();

        let err = read_source_document(&file_path).unwrap_err();
        assert!(err.contains("PDF'ten metin çıkarılamadı"));
    }

    #[test]
    fn rejects_corrupt_and_empty_pdf() {
        let dir = tempdir().unwrap();

        let corrupt_path = dir.path().join("broken.pdf");
        std::fs::write(&corrupt_path, b"not a real pdf payload").unwrap();
        let corrupt_err = read_source_document(&corrupt_path).unwrap_err();
        assert!(corrupt_err.contains("PDF dosyası okunamadı"));

        let empty_path = dir.path().join("empty.pdf");
        std::fs::write(&empty_path, b"").unwrap();
        let empty_err = read_source_document(&empty_path).unwrap_err();
        assert!(empty_err.contains("PDF dosyası boş"));
    }

    #[test]
    fn rejects_source_file_larger_than_25_mb() {
        let dir = tempdir().unwrap();
        let huge_path = dir.path().join("huge.txt");
        let file = File::create(&huge_path).unwrap();
        file.set_len(MAX_SOURCE_FILE_BYTES + 1).unwrap();

        let err = read_source_document(&huge_path).unwrap_err();
        assert!(err.contains("25 MB"));
    }

    #[test]
    fn rejects_docx_xml_larger_than_20_mb_zip_bomb_guard() {
        let dir = tempdir().unwrap();
        let bomb_path = dir.path().join("bomb.docx");
        let file = File::create(&bomb_path).unwrap();
        let mut zip = ZipWriter::new(file);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

        zip.start_file("word/document.xml", options).unwrap();
        zip.write_all(b"<w:document><w:body><w:p><w:r><w:t>")
            .unwrap();
        let chunk = vec![b'A'; 1024 * 1024];
        for _ in 0..21 {
            zip.write_all(&chunk).unwrap();
        }
        zip.write_all(b"</w:t></w:r></w:p></w:body></w:document>")
            .unwrap();
        zip.finish().unwrap();

        let err = read_source_document(&bomb_path).unwrap_err();
        assert!(err.contains("20 MB"));
    }

    #[test]
    fn rejects_dotfiles_and_sensitive_directories() {
        let dir = tempdir().unwrap();

        let dotfile = dir.path().join(".env.txt");
        std::fs::write(&dotfile, "SECRET=123").unwrap();
        assert!(read_source_document(&dotfile).is_err());

        let ssh_dir = dir.path().join(".ssh");
        std::fs::create_dir_all(&ssh_dir).unwrap();
        let ssh_note = ssh_dir.join("notes.txt");
        std::fs::write(&ssh_note, "private key notes").unwrap();
        assert!(read_source_document(&ssh_note).is_err());

        let aws_dir = dir.path().join(".aws");
        std::fs::create_dir_all(&aws_dir).unwrap();
        let aws_note = aws_dir.join("credentials.txt");
        std::fs::write(&aws_note, "aws_secret_access_key").unwrap();
        assert!(read_source_document(&aws_note).is_err());
    }

    #[test]
    fn prevalidate_pdf_bytes_rejects_over_200_page_objects_and_bombs() {
        let mut valid_200 =
            Vec::from(&b"%PDF-1.4\n1 0 obj << /Type /Pages /Count 200 >> endobj\n"[..]);
        for i in 0..200 {
            valid_200.extend_from_slice(
                format!("{} 0 obj << /Type /Page /Parent 1 0 R >> endobj\n", i + 2).as_bytes(),
            );
        }
        assert!(prevalidate_pdf_bytes(&valid_200).is_ok());

        let mut too_many_pages = valid_200.clone();
        too_many_pages.extend_from_slice(b"202 0 obj << /Type /Page /Parent 1 0 R >> endobj\n");
        let err = prevalidate_pdf_bytes(&too_many_pages).unwrap_err();
        assert!(err.contains("200"));

        let mut compact_too_many = Vec::from(&b"%PDF-1.4\n"[..]);
        for i in 0..201 {
            compact_too_many
                .extend_from_slice(format!("{} 0 obj<</Type/Page>>endobj\n", i + 1).as_bytes());
        }
        assert!(prevalidate_pdf_bytes(&compact_too_many).is_err());

        let inflated_count = b"%PDF-1.4\n1 0 obj << /Type /Pages /Count 5000 /Kids [2 0 R] >> endobj\n2 0 obj << /Type /Page >> endobj\n";
        assert!(prevalidate_pdf_bytes(inflated_count).is_err());

        let bogus_length =
            b"%PDF-1.4\n1 0 obj << /Length 999999999 >> stream\nabc\nendstream endobj\n";
        assert!(prevalidate_pdf_bytes(bogus_length).is_err());

        let filter_bomb = b"%PDF-1.4\n1 0 obj << /Filter [/FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode] /Length 3 >> stream\nabc\nendstream endobj\n";
        assert!(prevalidate_pdf_bytes(filter_bomb).is_err());

        let mut large_pages_dict = b"%PDF-1.4\n1 0 obj << ".to_vec();
        large_pages_dict.extend_from_slice(&vec![b' '; 10_000]);
        large_pages_dict.extend_from_slice(b"/Type /Pages /Count 999 /Kids [2 0 R] >> endobj\n");
        assert!(prevalidate_pdf_bytes(&large_pages_dict).is_err());

        let comment_and_string_pages_dict = b"%PDF-1.4\n1 0 obj << % <<\n/Title (<< fake >> \\) <<) /Type /Pages % >>\n/Count 999 /Kids [2 0 R] >> endobj\n";
        assert!(prevalidate_pdf_bytes(comment_and_string_pages_dict).is_err());

        let mut unclosed_pages_dict = b"%PDF-1.4\n1 0 obj << /Type /Pages /Count 999 ".to_vec();
        unclosed_pages_dict.extend_from_slice(&vec![b' '; 300_000]);
        let unclosed_err = prevalidate_pdf_bytes(&unclosed_pages_dict).unwrap_err();
        assert!(unclosed_err.contains("PDF sayfa ağacı sözlüğü okunamadı veya aşırı büyük."));
    }

    #[test]
    fn pdf_worker_memory_limit_helper_checks_footprint_and_resident_size() {
        let limit = PDF_WORKER_MEMORY_LIMIT_BYTES;
        assert!(!exceeds_pdf_worker_memory_limit(
            limit as u64,
            limit as u64,
            limit
        ));
        assert!(exceeds_pdf_worker_memory_limit(
            (limit as u64) + 1,
            0,
            limit
        ));
        assert!(exceeds_pdf_worker_memory_limit(
            0,
            (limit as u64) + 1,
            limit
        ));
    }

    #[test]
    fn pdf_worker_io_serializes_ok_and_err_responses() {
        let line1 = encode_test_pdf_hex("Merhaba izole PDF.");
        let content = format!("BT\n/F1 12 Tf\n72 720 Td\n{line1} Tj\nET");
        let pdf_bytes = build_minimal_pdf(&content);

        let mut ok_out = Vec::new();
        let ok_code = run_pdf_worker_io(Cursor::new(pdf_bytes), &mut ok_out);
        assert_eq!(ok_code, 0);
        let ok_resp: PdfWorkerResponse = serde_json::from_slice(&ok_out).unwrap();
        match ok_resp {
            PdfWorkerResponse::Ok(paragraphs) => assert_eq!(paragraphs, vec!["Merhaba izole PDF."]),
            PdfWorkerResponse::Err(e) => panic!("expected ok response, got err: {e}"),
        }

        let mut err_out = Vec::new();
        let err_code = run_pdf_worker_io(Cursor::new(b"not a pdf".to_vec()), &mut err_out);
        assert_eq!(err_code, 0);
        let err_resp: PdfWorkerResponse = serde_json::from_slice(&err_out).unwrap();
        match err_resp {
            PdfWorkerResponse::Err(msg) => assert!(msg.contains("PDF dosyası okunamadı")),
            PdfWorkerResponse::Ok(p) => panic!("expected err response, got ok: {p:?}"),
        }
    }

    #[test]
    fn extract_pdf_paragraphs_isolated_prevalidates_before_spawn() {
        let err = extract_pdf_paragraphs_isolated(b"not a pdf", std::time::Duration::from_secs(2))
            .unwrap_err();
        assert!(err.contains("PDF dosyası okunamadı"));
    }

    #[test]
    fn pdf_worker_process_handles_crash_timeout_and_valid_json() {
        let dir = tempdir().unwrap();

        #[cfg(windows)]
        let (crash_exe, crash_args): (&Path, &[&str]) = (Path::new("cmd"), &["/C", "exit", "1"]);
        #[cfg(not(windows))]
        let (crash_exe, crash_args): (&Path, &[&str]) = (Path::new("sh"), &["-c", "exit 1"]);

        let crash_err = run_pdf_worker_process(
            crash_exe,
            crash_args,
            b"%PDF-1.4\n",
            std::time::Duration::from_secs(2),
        )
        .unwrap_err();
        assert!(crash_err.contains("PDF dosyası güvenli şekilde çözümlenemedi"));

        #[cfg(windows)]
        let (sleep_exe, sleep_args): (&Path, &[&str]) =
            (Path::new("ping"), &["-n", "6", "127.0.0.1"]);
        #[cfg(not(windows))]
        let (sleep_exe, sleep_args): (&Path, &[&str]) = (Path::new("sleep"), &["5"]);

        let timeout_err = run_pdf_worker_process(
            sleep_exe,
            sleep_args,
            b"%PDF-1.4\n",
            std::time::Duration::from_millis(150),
        )
        .unwrap_err();
        assert!(timeout_err.contains("zaman aşımına uğradı"));

        let ok_json_path = dir.path().join("ok.json");
        std::fs::write(
            &ok_json_path,
            r#"{"ok":["Birinci paragraf.","İkinci paragraf."]}"#,
        )
        .unwrap();
        let ok_json_str = ok_json_path.to_string_lossy().to_string();

        #[cfg(windows)]
        let (cat_exe, cat_args_vec): (&Path, Vec<&str>) =
            (Path::new("cmd"), vec!["/C", "type", ok_json_str.as_str()]);
        #[cfg(not(windows))]
        let (cat_exe, cat_args_vec): (&Path, Vec<&str>) =
            (Path::new("cat"), vec![ok_json_str.as_str()]);

        let paragraphs = run_pdf_worker_process(
            cat_exe,
            &cat_args_vec,
            b"%PDF-1.4\n",
            std::time::Duration::from_secs(2),
        )
        .unwrap();
        assert_eq!(paragraphs, vec!["Birinci paragraf.", "İkinci paragraf."]);

        let bad_json_path = dir.path().join("bad.json");
        std::fs::write(&bad_json_path, b"truncated{not-json").unwrap();
        let bad_json_str = bad_json_path.to_string_lossy().to_string();

        #[cfg(windows)]
        let bad_args_vec = ["/C", "type", bad_json_str.as_str()];
        #[cfg(not(windows))]
        let bad_args_vec = [bad_json_str.as_str()];

        let bad_err = run_pdf_worker_process(
            cat_exe,
            &bad_args_vec,
            b"%PDF-1.4\n",
            std::time::Duration::from_secs(2),
        )
        .unwrap_err();
        assert!(bad_err.contains("PDF dosyası güvenli şekilde çözümlenemedi"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_object_layout_and_memory_limit_succeed() {
        #[cfg(target_pointer_width = "64")]
        assert_eq!(
            std::mem::size_of::<windows_job::JobObjectExtendedLimitInformation>(),
            144
        );
        let guard = windows_job::JobGuard::new(PDF_WORKER_MEMORY_LIMIT_BYTES).unwrap();
        drop(guard);
    }

    #[test]
    fn prevalidate_pdf_bytes_ignores_binary_stream_unmatched_parens_before_pages_dict() {
        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.4\n1 0 obj\n<< /Length 48 >>\nstream\n");
        pdf.extend_from_slice(&[0x80, 0xFF, b'(', b'(', b'(']);
        pdf.extend_from_slice(b" /Type /Pages /Count 99999 /Length 999999999 ");
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
        pdf.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
        pdf.extend_from_slice(b"3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n");

        assert!(prevalidate_pdf_bytes(&pdf).is_ok());

        let mut crlf_stream_pdf = Vec::new();
        crlf_stream_pdf.extend_from_slice(b"%PDF-1.4\n1 0 obj\n<< /Length 12 >>\nstream\r\n");
        crlf_stream_pdf.extend_from_slice(b"(((/Type/Page");
        crlf_stream_pdf.extend_from_slice(b"\r\nendstream\r\nendobj\r\n");
        crlf_stream_pdf.extend_from_slice(b"2 0 obj\r\n<< /Type /Pages /Count 1 >>\r\nendobj\r\n");

        assert!(prevalidate_pdf_bytes(&crlf_stream_pdf).is_ok());
    }

    #[test]
    fn parse_docx_xml_skips_mc_fallback_duplicate_text() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
  <w:body>
    <mc:AlternateContent>
      <mc:Choice Requires="wps">
        <w:p><w:r><w:t>Hello</w:t></w:r></w:p>
      </mc:Choice>
      <mc:Fallback>
        <w:p><w:r><w:t>Hello</w:t></w:r></w:p>
      </mc:Fallback>
    </mc:AlternateContent>
  </w:body>
</w:document>"#;

        let paragraphs = parse_docx_xml(xml).unwrap();
        assert_eq!(paragraphs, vec!["Hello"]);
    }

    #[test]
    fn read_source_document_enforces_2mb_extracted_text_limit_on_txt() {
        let dir = tempdir().unwrap();
        let file_path = dir.path().join("oversized_text.txt");
        let content = "a".repeat(MAX_PDF_TEXT_BYTES + 1);
        std::fs::write(&file_path, content).unwrap();

        let err = read_source_document(&file_path).unwrap_err();
        assert!(err.contains("2 MB"));
    }

    #[test]
    fn reads_docx_via_rels_when_document_xml_at_document2_and_rejects_traversal() {
        let dir = tempdir().unwrap();
        let docx_path = dir.path().join("strict_rels.docx");
        {
            let file = File::create(&docx_path).unwrap();
            let mut zip = ZipWriter::new(file);
            let options = SimpleFileOptions::default();

            let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId2" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument" Target="/word/./document2.xml"/>
</Relationships>"#;
            zip.start_file("_rels/.rels", options).unwrap();
            zip.write_all(rels.as_bytes()).unwrap();

            let doc_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Resolved via _rels/.rels</w:t></w:r></w:p>
    <w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p>
  </w:body>
</w:document>"#;
            zip.start_file("word/document2.xml", options).unwrap();
            zip.write_all(doc_xml.as_bytes()).unwrap();
            zip.finish().unwrap();
        }

        let doc = read_source_document(&docx_path).unwrap();
        assert_eq!(
            doc.paragraphs,
            vec!["Resolved via _rels/.rels", "Second paragraph"]
        );

        let traversal_path = dir.path().join("traversal.docx");
        {
            let file = File::create(&traversal_path).unwrap();
            let mut zip = ZipWriter::new(file);
            let options = SimpleFileOptions::default();

            let bad_rels = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="../secret.xml"/>
</Relationships>"#;
            zip.start_file("_rels/.rels", options).unwrap();
            zip.write_all(bad_rels.as_bytes()).unwrap();
            zip.finish().unwrap();
        }
        assert!(read_source_document(&traversal_path).is_err());

        assert!(normalize_docx_rel_target("word/document2.xml")
            .is_ok_and(|p| p == "word/document2.xml"));
        assert!(normalize_docx_rel_target("/word/./document2.xml")
            .is_ok_and(|p| p == "word/document2.xml"));
        assert!(normalize_docx_rel_target("").is_err());
        assert!(normalize_docx_rel_target("/").is_err());
        assert!(normalize_docx_rel_target("word/../document2.xml").is_err());
        assert!(normalize_docx_rel_target("http://evil.example/doc.xml").is_err());
    }

    #[test]
    fn prevalidate_pdf_bytes_rejects_unterminated_stream_and_allows_stream_horizontal_ws() {
        let unterminated = b"%PDF-1.4\n1 0 obj << /Length 10 >> stream\nabcdefghij";
        let err = prevalidate_pdf_bytes(unterminated).unwrap_err();
        assert!(err.contains("sonlandırılmamış akış"));

        let mut ws_stream = Vec::new();
        ws_stream.extend_from_slice(b"%PDF-1.4\n1 0 obj\n<< /Length 25 >>\nstream \t\n");
        ws_stream.extend_from_slice(b"(((( /Type /Pages /Count 9999 ");
        ws_stream.extend_from_slice(b"\nendstream\nendobj\n");
        ws_stream.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Count 1 >>\nendobj\n");
        assert!(prevalidate_pdf_bytes(&ws_stream).is_ok());
    }

    #[test]
    fn prevalidate_pdf_bytes_rejects_unclosed_or_oversized_literal_strings() {
        let unclosed_prefix =
            b"%PDF-1.4\n99 0 obj\n((((\nendobj\n1 0 obj << /Type /Pages /Count 5000 >> endobj\n";
        assert!(prevalidate_pdf_bytes(unclosed_prefix).is_err());

        let mut oversized_lit = b"%PDF-1.4\n1 0 obj\n(".to_vec();
        oversized_lit.extend_from_slice(&vec![b'A'; MAX_PDF_LITERAL_STRING_BYTES + 16]);
        oversized_lit.extend_from_slice(b")\nendobj\n");
        assert!(prevalidate_pdf_bytes(&oversized_lit).is_err());
    }

    #[test]
    fn prevalidate_pdf_bytes_decodes_hex_escaped_names_and_bounds_objstm() {
        let hex_pages_count =
            b"%PDF-1.4\n1 0 obj << /#54ype /#50ages /#43ount 5000 /Kids [2 0 R] >> endobj\n";
        assert!(prevalidate_pdf_bytes(hex_pages_count).is_err());

        let mut hex_many_pages = Vec::from(&b"%PDF-1.4\n"[..]);
        for idx in 0..201 {
            hex_many_pages.extend_from_slice(
                format!("{} 0 obj<</#54ype/P#61ge>>endobj\n", idx + 1).as_bytes(),
            );
        }
        assert!(prevalidate_pdf_bytes(&hex_many_pages).is_err());

        let hex_length =
            b"%PDF-1.4\n1 0 obj << /#4Cength 999999999 >> stream\nabc\nendstream endobj\n";
        assert!(prevalidate_pdf_bytes(hex_length).is_err());

        let hex_filter = b"%PDF-1.4\n1 0 obj << /#46ilter [/FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode] /Length 3 >> stream\nabc\nendstream endobj\n";
        assert!(prevalidate_pdf_bytes(hex_filter).is_err());

        let shadowed_type_key =
            b"%PDF-1.4\n1 0 obj << /Dummy /Type /Type /Pages /Count 5000 >> endobj\n";
        assert!(prevalidate_pdf_bytes(shadowed_type_key).is_err());

        let valid_objstm =
            b"%PDF-1.4\n1 0 obj << /Type /ObjStm /N 10 /First 20 /Length 3 >> stream\nabc\nendstream endobj\n";
        assert!(prevalidate_pdf_bytes(valid_objstm).is_ok());

        let excessive_objstm_n =
            b"%PDF-1.4\n1 0 obj << /Type /#4fbjStm /#4e 50000 /First 20 /Length 3 >> stream\nabc\nendstream endobj\n";
        assert!(prevalidate_pdf_bytes(excessive_objstm_n).is_err());
    }

    #[test]
    fn linux_proc_status_parser_ignores_virtual_size_and_enforces_rss_or_swap_limits() {
        let webkit_status = "\
Name:\tkabin
VmPeak:\t 2450000 kB
VmSize:\t 2400000 kB
VmRSS:\t   32768 kB
RssAnon:\t   10240 kB
RssFile:\t   22528 kB
VmSwap:\t       0 kB
";
        let (anon, rss) = parse_linux_proc_status_memory_bytes(webkit_status).unwrap();
        assert!(!exceeds_pdf_worker_memory_limit(
            anon,
            rss,
            PDF_WORKER_MEMORY_LIMIT_BYTES
        ));

        let bomb_status = "\
Name:\tkabin
VmSize:\t 3100000 kB
VmRSS:\t  307200 kB
RssAnon:\t  286720 kB
VmSwap:\t  256000 kB
";
        let (bomb_anon, bomb_rss) = parse_linux_proc_status_memory_bytes(bomb_status).unwrap();
        assert!(exceeds_pdf_worker_memory_limit(
            bomb_anon,
            bomb_rss,
            PDF_WORKER_MEMORY_LIMIT_BYTES
        ));
    }
}
