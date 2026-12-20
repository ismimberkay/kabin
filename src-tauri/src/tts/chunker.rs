use crate::models::TextChunkMeta;

struct RawChunk {
    text: String,
    start_char: usize,
    end_char: usize,
}

fn trim_with_char_offset(s: &str, base_char: usize) -> Option<(&str, usize, usize)> {
    let mut lead_bytes = 0usize;
    let mut lead_chars = 0usize;
    for (idx, ch) in s.char_indices() {
        if !ch.is_whitespace() {
            lead_bytes = idx;
            break;
        }
        lead_chars += 1;
        lead_bytes = idx + ch.len_utf8();
    }
    let rest = &s[lead_bytes..];
    if rest.is_empty() {
        return None;
    }
    let trimmed = rest.trim_end();
    let trimmed_chars = trimmed.chars().count();
    let start = base_char + lead_chars;
    Some((trimmed, start, start + trimmed_chars))
}

pub fn chunk_text(text: &str, max_chars: usize) -> Vec<TextChunkMeta> {
    let limit = max_chars.max(1);

    let mut paragraphs: Vec<(&str, usize, usize)> = Vec::new();
    let mut line_start_byte = 0usize;
    let mut line_start_char = 0usize;
    let mut char_pos = 0usize;
    let mut iter = text.char_indices().peekable();

    while let Some((byte_idx, ch)) = iter.next() {
        if ch == '\r' {
            let line = &text[line_start_byte..byte_idx];
            if let Some((trimmed, start, end)) = trim_with_char_offset(line, line_start_char) {
                paragraphs.push((trimmed, start, end));
            }
            char_pos += 1;
            if let Some(&(_, '\n')) = iter.peek() {
                iter.next();
                char_pos += 1;
            }
            line_start_byte = iter.peek().map(|&(idx, _)| idx).unwrap_or(text.len());
            line_start_char = char_pos;
        } else if ch == '\n' {
            let line = &text[line_start_byte..byte_idx];
            if let Some((trimmed, start, end)) = trim_with_char_offset(line, line_start_char) {
                paragraphs.push((trimmed, start, end));
            }
            char_pos += 1;
            line_start_byte = byte_idx + 1;
            line_start_char = char_pos;
        } else {
            char_pos += 1;
        }
    }

    if line_start_byte < text.len() {
        let line = &text[line_start_byte..];
        if let Some((trimmed, start, end)) = trim_with_char_offset(line, line_start_char) {
            paragraphs.push((trimmed, start, end));
        }
    }

    if paragraphs.is_empty() {
        return Vec::new();
    }

    let mut raw_chunks: Vec<RawChunk> = Vec::new();
    let mut current = String::new();
    let mut current_len: usize = 0;
    let mut current_start: usize = 0;
    let mut current_end: usize = 0;

    for (para, para_start, para_end) in paragraphs {
        let para_len = para_end - para_start;

        if para_len > limit {
            if !current.is_empty() {
                raw_chunks.push(RawChunk {
                    text: std::mem::take(&mut current),
                    start_char: current_start,
                    end_char: current_end,
                });
                current_len = 0;
            }
            raw_chunks.extend(split_long_paragraph(para, para_start, limit));
            continue;
        }

        if current.is_empty() {
            current.push_str(para);
            current_len = para_len;
            current_start = para_start;
            current_end = para_end;
        } else if current_len + 2 + para_len <= limit {
            current.push_str("\n\n");
            current.push_str(para);
            current_len += 2 + para_len;
            current_end = para_end;
        } else {
            raw_chunks.push(RawChunk {
                text: std::mem::take(&mut current),
                start_char: current_start,
                end_char: current_end,
            });
            current.push_str(para);
            current_len = para_len;
            current_start = para_start;
            current_end = para_end;
        }
    }

    if !current.is_empty() {
        raw_chunks.push(RawChunk {
            text: current,
            start_char: current_start,
            end_char: current_end,
        });
    }

    let total_chars: usize = raw_chunks.iter().map(|c| c.text.chars().count()).sum();
    if total_chars == 0 {
        return Vec::new();
    }

    raw_chunks
        .into_iter()
        .enumerate()
        .map(|(index, chunk)| {
            let char_len = chunk.text.chars().count();
            let weight = char_len as f64 / total_chars as f64;

            TextChunkMeta {
                index,
                text: chunk.text,
                start_char: chunk.start_char,
                end_char: chunk.end_char,
                weight,
                start_sec: None,
                duration_sec: None,
                speech_start_sec: None,
                speech_end_sec: None,
                word_timings: None,
            }
        })
        .collect()
}

fn split_long_paragraph(paragraph: &str, base_char: usize, limit: usize) -> Vec<RawChunk> {
    let sentences = split_sentences(paragraph, base_char);
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut current_len: usize = 0;
    let mut current_start: usize = 0;
    let mut current_end: usize = 0;

    for (sentence, sent_start, sent_end) in sentences {
        let sent_len = sent_end - sent_start;

        if sent_len > limit {
            if !current.is_empty() {
                chunks.push(RawChunk {
                    text: std::mem::take(&mut current),
                    start_char: current_start,
                    end_char: current_end,
                });
                current_len = 0;
            }
            chunks.extend(split_by_words(sentence, sent_start, limit));
            continue;
        }

        if current.is_empty() {
            current.push_str(sentence);
            current_len = sent_len;
            current_start = sent_start;
            current_end = sent_end;
        } else if current_len + 1 + sent_len <= limit {
            current.push(' ');
            current.push_str(sentence);
            current_len += 1 + sent_len;
            current_end = sent_end;
        } else {
            chunks.push(RawChunk {
                text: std::mem::take(&mut current),
                start_char: current_start,
                end_char: current_end,
            });
            current.push_str(sentence);
            current_len = sent_len;
            current_start = sent_start;
            current_end = sent_end;
        }
    }

    if !current.is_empty() {
        chunks.push(RawChunk {
            text: current,
            start_char: current_start,
            end_char: current_end,
        });
    }

    chunks
}

fn split_sentences(paragraph: &str, base_char: usize) -> Vec<(&str, usize, usize)> {
    let mut sentences = Vec::new();
    let mut start_byte = 0usize;
    let mut start_char_rel = 0usize;
    let mut char_pos = 0usize;
    let mut iter = paragraph.char_indices().peekable();

    while let Some((idx, ch)) = iter.next() {
        char_pos += 1;
        if matches!(ch, '.' | '!' | '?') {
            if let Some(&(next_idx, next_ch)) = iter.peek() {
                if next_ch.is_whitespace() {
                    let end_byte = idx + ch.len_utf8();
                    if let Some((seg, seg_start, seg_end)) = trim_with_char_offset(
                        &paragraph[start_byte..end_byte],
                        base_char + start_char_rel,
                    ) {
                        sentences.push((seg, seg_start, seg_end));
                    }
                    start_byte = next_idx;
                    start_char_rel = char_pos;
                }
            }
        }
    }

    if let Some((tail, tail_start, tail_end)) =
        trim_with_char_offset(&paragraph[start_byte..], base_char + start_char_rel)
    {
        sentences.push((tail, tail_start, tail_end));
    }

    sentences
}

fn split_by_words(text: &str, base_char: usize, limit: usize) -> Vec<RawChunk> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut current_len: usize = 0;
    let mut current_start: usize = 0;
    let mut current_end: usize = 0;

    let mut words: Vec<(&str, usize, usize)> = Vec::new();
    let mut in_word = false;
    let mut word_start_byte = 0usize;
    let mut word_start_char = 0usize;
    let mut char_pos = 0usize;

    for (idx, ch) in text.char_indices() {
        if ch.is_whitespace() {
            if in_word {
                words.push((
                    &text[word_start_byte..idx],
                    base_char + word_start_char,
                    base_char + char_pos,
                ));
                in_word = false;
            }
        } else if !in_word {
            word_start_byte = idx;
            word_start_char = char_pos;
            in_word = true;
        }
        char_pos += 1;
    }
    if in_word {
        words.push((
            &text[word_start_byte..],
            base_char + word_start_char,
            base_char + char_pos,
        ));
    }

    for (word, word_start, word_end) in words {
        let word_len = word_end - word_start;

        if word_len > limit {
            if !current.is_empty() {
                chunks.push(RawChunk {
                    text: std::mem::take(&mut current),
                    start_char: current_start,
                    end_char: current_end,
                });
                current_len = 0;
            }
            chunks.extend(split_by_chars(word, word_start, limit));
            continue;
        }

        if current.is_empty() {
            current.push_str(word);
            current_len = word_len;
            current_start = word_start;
            current_end = word_end;
        } else if current_len + 1 + word_len <= limit {
            current.push(' ');
            current.push_str(word);
            current_len += 1 + word_len;
            current_end = word_end;
        } else {
            chunks.push(RawChunk {
                text: std::mem::take(&mut current),
                start_char: current_start,
                end_char: current_end,
            });
            current.push_str(word);
            current_len = word_len;
            current_start = word_start;
            current_end = word_end;
        }
    }

    if !current.is_empty() {
        chunks.push(RawChunk {
            text: current,
            start_char: current_start,
            end_char: current_end,
        });
    }

    chunks
}

fn split_by_chars(word: &str, base_char: usize, limit: usize) -> Vec<RawChunk> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut count = 0usize;
    let mut chunk_start = base_char;

    for ch in word.chars() {
        current.push(ch);
        count += 1;
        if count == limit {
            chunks.push(RawChunk {
                text: std::mem::take(&mut current),
                start_char: chunk_start,
                end_char: chunk_start + count,
            });
            chunk_start += count;
            count = 0;
        }
    }

    if !current.is_empty() {
        chunks.push(RawChunk {
            text: current,
            start_char: chunk_start,
            end_char: chunk_start + count,
        });
    }

    chunks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_empty_for_blank_input() {
        assert!(chunk_text("   \n\n\t ", 3000).is_empty());
    }

    #[test]
    fn groups_paragraphs_up_to_limit_and_normalizes_weights() {
        let input = "Alpha paragraph.\n\nBeta paragraph.\n\nGamma paragraph.";
        let chunks = chunk_text(input, 36);

        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0].index, 0);
        assert_eq!(chunks[0].text, "Alpha paragraph.\n\nBeta paragraph.");
        assert_eq!(chunks[1].index, 1);
        assert_eq!(chunks[1].text, "Gamma paragraph.");

        let weight_sum: f64 = chunks.iter().map(|c| c.weight).sum();
        assert!((weight_sum - 1.0).abs() < 1e-9);
    }

    #[test]
    fn splits_oversized_paragraph_on_sentence_boundaries() {
        let input =
            "First sentence is short. Second sentence is also short! Third sentence ends here?";
        let chunks = chunk_text(input, 35);

        assert_eq!(chunks.len(), 3);
        assert_eq!(chunks[0].text, "First sentence is short.");
        assert_eq!(chunks[1].text, "Second sentence is also short!");
        assert_eq!(chunks[2].text, "Third sentence ends here?");
    }

    #[test]
    fn falls_back_to_word_and_char_boundaries_with_unicode() {
        let input = "İstanbul şehrinde çok uzun bir cümle noktalama olmadan devam ediyor";
        let chunks = chunk_text(input, 20);

        assert!(chunks.len() >= 3);
        for chunk in &chunks {
            assert!(chunk.text.chars().count() <= 20);
        }

        let long_word = "ğüşıöçĞÜŞİÖÇ";
        let word_chunks = chunk_text(long_word, 5);
        assert_eq!(word_chunks.len(), 3);
        assert_eq!(word_chunks[0].text, "ğüşıö");
        assert_eq!(word_chunks[1].text, "çĞÜŞİ");
        assert_eq!(word_chunks[2].text, "ÖÇ");
    }

    #[test]
    fn computes_exact_source_char_offsets_for_sentence_and_char_splits() {
        let sentence_input =
            "First sentence is short. Second sentence is also short! Third sentence ends here?";
        let sentence_chunks = chunk_text(sentence_input, 35);
        let chars: Vec<char> = sentence_input.chars().collect();
        for chunk in &sentence_chunks {
            let slice: String = chars[chunk.start_char..chunk.end_char].iter().collect();
            assert_eq!(slice, chunk.text);
        }

        let long_word = "ğüşıöçĞÜŞİÖÇ";
        let word_chunks = chunk_text(long_word, 5);
        let wchars: Vec<char> = long_word.chars().collect();
        for chunk in &word_chunks {
            let slice: String = wchars[chunk.start_char..chunk.end_char].iter().collect();
            assert_eq!(slice, chunk.text);
        }

        let para_input = "Alpha paragraph.\n\nBeta paragraph.\n\nGamma paragraph.";
        let para_chunks = chunk_text(para_input, 36);
        let pchars: Vec<char> = para_input.chars().collect();
        for chunk in &para_chunks {
            let slice: String = pchars[chunk.start_char..chunk.end_char].iter().collect();
            assert_eq!(slice, chunk.text);
        }
    }

    #[test]
    fn preserves_exact_char_offsets_across_crlf_and_standalone_cr() {
        let crlf_input =
            "  Birinci paragraf.\r\n\r\nİkinci paragraf burada! Üçüncü cümle?\r\n\r\nSon paragraf.  ";
        let crlf_chars: Vec<char> = crlf_input.chars().collect();
        let crlf_chunks = chunk_text(crlf_input, 28);
        assert_eq!(crlf_chunks.len(), 4);
        for chunk in &crlf_chunks {
            let slice: String = crlf_chars[chunk.start_char..chunk.end_char]
                .iter()
                .collect();
            assert_eq!(slice, chunk.text);
        }

        let grouped_crlf = chunk_text("Alpha.\r\n\r\nBeta.\r\n\r\nGamma.", 20);
        let grouped_chars: Vec<char> = "Alpha.\r\n\r\nBeta.\r\n\r\nGamma.".chars().collect();
        assert_eq!(grouped_crlf.len(), 2);
        let first_slice: String = grouped_chars
            [grouped_crlf[0].start_char..grouped_crlf[0].end_char]
            .iter()
            .collect();
        assert_eq!(first_slice, "Alpha.\r\n\r\nBeta.");
        let second_slice: String = grouped_chars
            [grouped_crlf[1].start_char..grouped_crlf[1].end_char]
            .iter()
            .collect();
        assert_eq!(second_slice, "Gamma.");

        let cr_input = "First CR line.\rSecond CR line.\r\rThird CR line.\r";
        let cr_chars: Vec<char> = cr_input.chars().collect();
        let cr_chunks = chunk_text(cr_input, 20);
        assert_eq!(cr_chunks.len(), 3);
        for chunk in &cr_chunks {
            let slice: String = cr_chars[chunk.start_char..chunk.end_char].iter().collect();
            assert_eq!(slice, chunk.text);
        }
    }
}
