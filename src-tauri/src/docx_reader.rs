use crate::models::SourceDocument;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

const MAX_SOURCE_FILE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_DOCX_XML_BYTES: u64 = 20 * 1024 * 1024;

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
    let title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Untitled")
        .to_string();

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .ok_or_else(|| "File has no extension. Expected .txt, .docx, or .pdf.".to_string())?;

    let meta = std::fs::metadata(path).map_err(|e| format!("Dosya bilgisi okunamadı: {e}"))?;
    if meta.len() > MAX_SOURCE_FILE_BYTES {
        return Err(
            "Dosya boyutu 25 MB sınırını aşıyor; lütfen daha küçük bir belge seçin.".to_string(),
        );
    }

    match ext.as_str() {
        "txt" => {
            let raw = std::fs::read_to_string(path)
                .map_err(|e| format!("Failed to read text file: {e}"))?;
            Ok(parse_text_document(title, &raw))
        }
        "docx" => {
            let xml = extract_docx_document_xml(path)?;
            let paragraphs = parse_docx_xml(&xml)?;
            Ok(build_document(title, paragraphs))
        }
        "pdf" => {
            let paragraphs = extract_pdf_paragraphs(path)?;
            Ok(build_document(title, paragraphs))
        }
        other => Err(format!(
            "Unsupported file format '.{other}'. Expected .txt, .docx, or .pdf."
        )),
    }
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

fn extract_docx_document_xml(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("Failed to open DOCX file: {e}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|e| format!("Failed to open DOCX archive: {e}"))?;
    let doc_entry = archive
        .by_name("word/document.xml")
        .map_err(|e| format!("Missing word/document.xml in DOCX archive: {e}"))?;

    let mut raw_bytes = Vec::new();
    doc_entry
        .take(MAX_DOCX_XML_BYTES + 1)
        .read_to_end(&mut raw_bytes)
        .map_err(|e| format!("Failed to read word/document.xml: {e}"))?;
    if raw_bytes.len() as u64 > MAX_DOCX_XML_BYTES {
        return Err(
            "DOCX belgesinin açılmış XML boyutu 20 MB güvenlik sınırını aşıyor.".to_string(),
        );
    }

    String::from_utf8(raw_bytes)
        .map_err(|e| format!("Failed to decode word/document.xml as UTF-8: {e}"))
}

fn parse_docx_xml(xml: &str) -> Result<Vec<String>, String> {
    let mut reader = Reader::from_str(xml);
    let mut paragraphs = Vec::new();
    let mut current = String::new();
    let mut in_paragraph_depth: usize = 0;
    let mut in_text = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => match e.local_name().as_ref() {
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
            },
            Ok(Event::Empty(e)) => {
                if in_paragraph_depth > 0 {
                    match e.local_name().as_ref() {
                        b"br" | b"cr" => current.push('\n'),
                        b"tab" => current.push('\t'),
                        _ => {}
                    }
                }
            }
            Ok(Event::Text(e)) => {
                if in_paragraph_depth > 0 && in_text {
                    let unescaped = e
                        .unescape()
                        .map_err(|err| format!("Failed to decode DOCX XML text: {err}"))?;
                    current.push_str(&unescaped);
                }
            }
            Ok(Event::CData(e)) => {
                if in_paragraph_depth > 0 && in_text {
                    current.push_str(&String::from_utf8_lossy(e.as_ref()));
                }
            }
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                b"t" => {
                    in_text = false;
                }
                b"p" => {
                    flush_paragraph(&mut current, &mut paragraphs);
                    in_paragraph_depth = in_paragraph_depth.saturating_sub(1);
                    in_text = false;
                }
                _ => {}
            },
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

fn extract_pdf_paragraphs(path: &Path) -> Result<Vec<String>, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("PDF dosyası okunamadı: {e}"))?;
    if bytes.is_empty() {
        return Err("PDF dosyası boş veya geçersiz.".to_string());
    }

    let extracted = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        pdf_extract::extract_text_from_mem_by_pages(&bytes)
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
            if lower.contains("encrypt") || lower.contains("decrypt") || lower.contains("password") {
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

    let paragraphs: Vec<String> = pages
        .iter()
        .flat_map(|page| parse_pdf_page_paragraphs(page))
        .collect();

    if paragraphs.is_empty() {
        return Err(
            "PDF'ten metin çıkarılamadı; taranmış (görsel) veya şifreli bir PDF olabilir."
                .to_string(),
        );
    }

    Ok(paragraphs)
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
    use std::io::Write;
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

        let objects = vec![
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
        let content = format!(
            "BT\n/F1 12 Tf\n72 720 Td\n{line1} Tj\n0 -36 Td\n{line2} Tj\nET"
        );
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
        let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

        zip.start_file("word/document.xml", options).unwrap();
        zip.write_all(b"<w:document><w:body><w:p><w:r><w:t>").unwrap();
        let chunk = vec![b'A'; 1024 * 1024];
        for _ in 0..21 {
            zip.write_all(&chunk).unwrap();
        }
        zip.write_all(b"</w:t></w:r></w:p></w:body></w:document>").unwrap();
        zip.finish().unwrap();

        let err = read_source_document(&bomb_path).unwrap_err();
        assert!(err.contains("20 MB"));
    }
}
