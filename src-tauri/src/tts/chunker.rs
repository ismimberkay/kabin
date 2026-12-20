use crate::models::TextChunkMeta;

pub fn chunk_text(text: &str, max_chars: usize) -> Vec<TextChunkMeta> {
    let limit = max_chars.max(1);
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");

    let paragraphs: Vec<&str> = normalized
        .split('\n')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect();

    if paragraphs.is_empty() {
        return Vec::new();
    }

    let mut raw_chunks: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_len: usize = 0;

    for para in paragraphs {
        let para_len = para.chars().count();

        if para_len > limit {
            if !current.is_empty() {
                raw_chunks.push(std::mem::take(&mut current));
                current_len = 0;
            }
            raw_chunks.extend(split_long_paragraph(para, limit));
            continue;
        }

        if current.is_empty() {
            current.push_str(para);
            current_len = para_len;
        } else if current_len + 2 + para_len <= limit {
            current.push_str("\n\n");
            current.push_str(para);
            current_len += 2 + para_len;
        } else {
            raw_chunks.push(std::mem::take(&mut current));
            current.push_str(para);
            current_len = para_len;
        }
    }

    if !current.is_empty() {
        raw_chunks.push(current);
    }

    let total_chars: usize = raw_chunks.iter().map(|c| c.chars().count()).sum();
    if total_chars == 0 {
        return Vec::new();
    }

    let mut cursor: usize = 0;
    raw_chunks
        .into_iter()
        .enumerate()
        .map(|(index, chunk)| {
            let char_len = chunk.chars().count();
            let start_char = cursor;
            let end_char = start_char + char_len;
            cursor = end_char + 2;
            let weight = char_len as f64 / total_chars as f64;

            TextChunkMeta {
                index,
                text: chunk,
                start_char,
                end_char,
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

fn split_long_paragraph(paragraph: &str, limit: usize) -> Vec<String> {
    let sentences = split_sentences(paragraph);
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut current_len: usize = 0;

    for sentence in sentences {
        let sent_len = sentence.chars().count();

        if sent_len > limit {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
                current_len = 0;
            }
            chunks.extend(split_by_words(&sentence, limit));
            continue;
        }

        if current.is_empty() {
            current.push_str(&sentence);
            current_len = sent_len;
        } else if current_len + 1 + sent_len <= limit {
            current.push(' ');
            current.push_str(&sentence);
            current_len += 1 + sent_len;
        } else {
            chunks.push(std::mem::take(&mut current));
            current.push_str(&sentence);
            current_len = sent_len;
        }
    }

    if !current.is_empty() {
        chunks.push(current);
    }

    chunks
}

fn split_sentences(paragraph: &str) -> Vec<String> {
    let mut sentences = Vec::new();
    let mut start = 0usize;
    let mut iter = paragraph.char_indices().peekable();

    while let Some((idx, ch)) = iter.next() {
        if matches!(ch, '.' | '!' | '?') {
            if let Some(&(next_idx, next_ch)) = iter.peek() {
                if next_ch.is_whitespace() {
                    let end = idx + ch.len_utf8();
                    let segment = paragraph[start..end].trim();
                    if !segment.is_empty() {
                        sentences.push(segment.to_string());
                    }
                    start = next_idx;
                }
            }
        }
    }

    let tail = paragraph[start..].trim();
    if !tail.is_empty() {
        sentences.push(tail.to_string());
    }

    sentences
}

fn split_by_words(text: &str, limit: usize) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut current_len: usize = 0;

    for word in text.split_whitespace() {
        let word_len = word.chars().count();

        if word_len > limit {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
                current_len = 0;
            }
            chunks.extend(split_by_chars(word, limit));
            continue;
        }

        if current.is_empty() {
            current.push_str(word);
            current_len = word_len;
        } else if current_len + 1 + word_len <= limit {
            current.push(' ');
            current.push_str(word);
            current_len += 1 + word_len;
        } else {
            chunks.push(std::mem::take(&mut current));
            current.push_str(word);
            current_len = word_len;
        }
    }

    if !current.is_empty() {
        chunks.push(current);
    }

    chunks
}

fn split_by_chars(word: &str, limit: usize) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut count = 0usize;

    for ch in word.chars() {
        current.push(ch);
        count += 1;
        if count == limit {
            chunks.push(std::mem::take(&mut current));
            count = 0;
        }
    }

    if !current.is_empty() {
        chunks.push(current);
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
        let input = "First sentence is short. Second sentence is also short! Third sentence ends here?";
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
}
