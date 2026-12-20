use kabin_lib::docx_reader::PDF_WORKER_FLAG;
use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

fn invoke_pdf_worker(input: &[u8]) -> Value {
    let bin = env!("CARGO_BIN_EXE_kabin");
    let mut child = Command::new(bin)
        .arg(PDF_WORKER_FLAG)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("failed to spawn kabin binary in PDF worker mode");

    let payload = input.to_vec();
    let mut stdin = child.stdin.take().expect("missing worker stdin");
    let writer = std::thread::spawn(move || {
        let _ = stdin.write_all(&payload);
        let _ = stdin.flush();
    });

    let output = child
        .wait_with_output()
        .expect("failed waiting on kabin PDF worker");
    writer.join().expect("stdin writer panicked");

    assert!(
        output.status.success(),
        "expected worker exit code 0, got {:?}; stderr: {}",
        output.status.code(),
        String::from_utf8_lossy(&output.stderr)
    );

    serde_json::from_slice(&output.stdout).unwrap_or_else(|e| {
        panic!(
            "worker stdout was not valid JSON ({e}): {}",
            String::from_utf8_lossy(&output.stdout)
        )
    })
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
fn pdf_worker_binary_extracts_paragraphs_from_valid_minimal_pdf() {
    let line1 = encode_test_pdf_hex("İstanbul konferansı başladı.");
    let line2 = encode_test_pdf_hex("İkinci paragraf metni.");
    let content = format!("BT\n/F1 12 Tf\n72 720 Td\n{line1} Tj\n0 -36 Td\n{line2} Tj\nET");
    let pdf = build_minimal_pdf(&content);

    let resp = invoke_pdf_worker(&pdf);
    assert!(resp.get("err").is_none(), "unexpected error: {resp}");
    assert_eq!(
        resp.get("ok"),
        Some(&json!([
            "İstanbul konferansı başladı.",
            "İkinci paragraf metni."
        ]))
    );
}

#[test]
fn pdf_worker_binary_rejects_empty_and_corrupt_inputs_with_json_error() {
    let empty_resp = invoke_pdf_worker(b"");
    assert!(empty_resp.get("ok").is_none());
    let empty_err = empty_resp["err"].as_str().expect("expected err string");
    assert!(empty_err.contains("boş"), "unexpected err: {empty_err}");

    let corrupt_resp = invoke_pdf_worker(b"not a real pdf binary");
    assert!(corrupt_resp.get("ok").is_none());
    let corrupt_err = corrupt_resp["err"].as_str().expect("expected err string");
    assert!(
        corrupt_err.contains("PDF dosyası okunamadı"),
        "unexpected err: {corrupt_err}"
    );

    let unterminated_resp =
        invoke_pdf_worker(b"%PDF-1.4\n1 0 obj << /Length 8 >> stream\nabcdefgh");
    assert!(unterminated_resp.get("ok").is_none());
    let unterminated_err = unterminated_resp["err"]
        .as_str()
        .expect("expected err string");
    assert!(
        unterminated_err.contains("sonlandırılmamış akış"),
        "unexpected err: {unterminated_err}"
    );
}

#[test]
fn pdf_worker_binary_rejects_over_limit_pages_and_filter_bombs_with_json_error() {
    let mut over_limit_pages = Vec::from(&b"%PDF-1.4\n"[..]);
    for i in 0..201 {
        over_limit_pages
            .extend_from_slice(format!("{} 0 obj << /Type /Page >> endobj\n", i + 1).as_bytes());
    }
    let pages_resp = invoke_pdf_worker(&over_limit_pages);
    assert!(pages_resp.get("ok").is_none());
    let pages_err = pages_resp["err"].as_str().expect("expected err string");
    assert!(pages_err.contains("200"), "unexpected err: {pages_err}");

    let filter_bomb = b"%PDF-1.4\n1 0 obj << /Filter [/FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode] /Length 3 >> stream\nabc\nendstream endobj\n";
    let bomb_resp = invoke_pdf_worker(filter_bomb);
    assert!(bomb_resp.get("ok").is_none());
    let bomb_err = bomb_resp["err"].as_str().expect("expected err string");
    assert!(
        bomb_err.contains("sıkıştırma filtresi"),
        "unexpected err: {bomb_err}"
    );
}
