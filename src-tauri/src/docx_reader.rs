use crate::models::SourceDocument;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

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
        .ok_or_else(|| "File has no extension. Expected .txt or .docx.".to_string())?;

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
        other => Err(format!(
            "Unsupported file format '.{other}'. Expected .txt or .docx."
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
    let mut doc_entry = archive
        .by_name("word/document.xml")
        .map_err(|e| format!("Missing word/document.xml in DOCX archive: {e}"))?;

    let mut xml = String::new();
    doc_entry
        .read_to_string(&mut xml)
        .map_err(|e| format!("Failed to read word/document.xml: {e}"))?;
    Ok(xml)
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
        let file_path = dir.path().join("notes.pdf");
        std::fs::write(&file_path, "dummy").unwrap();

        let err = read_source_document(&file_path).unwrap_err();
        assert!(err.contains("Unsupported file format"));
    }
}
