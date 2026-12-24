use std::cmp::Ordering;

fn to_decimal_digit(ch: char) -> Option<u8> {
    if ch.is_ascii_digit() {
        Some((ch as u32 - '0' as u32) as u8)
    } else if ('\u{FF10}'..='\u{FF19}').contains(&ch) {
        Some((ch as u32 - '\u{FF10}' as u32) as u8)
    } else {
        None
    }
}

/// Compares two strings in human/natural order (e.g. `"2.png" < "10.png"`,
/// `"Chapter 2" < "Chapter 10"`, `"第２話" < "第１０話"`), case-insensitively first,
/// with a deterministic tie-breaker on exact bytes so total ordering is guaranteed.
#[must_use]
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let mut chars_a = a.chars().peekable();
    let mut chars_b = b.chars().peekable();

    loop {
        match (chars_a.peek(), chars_b.peek()) {
            (None, None) => return a.cmp(b),
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(&ca), Some(&cb)) => {
                if to_decimal_digit(ca).is_some() && to_decimal_digit(cb).is_some() {
                    let ord = compare_numeric_runs(&mut chars_a, &mut chars_b);
                    if ord != Ordering::Equal {
                        return ord;
                    }
                } else {
                    let _ = chars_a.next();
                    let _ = chars_b.next();
                    let ord = compare_chars_case_insensitive(ca, cb);
                    if ord != Ordering::Equal {
                        return ord;
                    }
                }
            }
        }
    }
}

/// Zero-allocation comparison of two decimal digit runs (ASCII and full-width Unicode digits).
fn compare_numeric_runs<I>(
    a: &mut std::iter::Peekable<I>,
    b: &mut std::iter::Peekable<I>,
) -> Ordering
where
    I: Iterator<Item = char>,
{
    let mut raw_len_a = 0usize;
    while let Some(&ch) = a.peek() {
        match to_decimal_digit(ch) {
            Some(0) => {
                let _ = a.next();
                raw_len_a += 1;
            }
            _ => break,
        }
    }

    let mut raw_len_b = 0usize;
    while let Some(&ch) = b.peek() {
        match to_decimal_digit(ch) {
            Some(0) => {
                let _ = b.next();
                raw_len_b += 1;
            }
            _ => break,
        }
    }

    let mut sig_len_a = 0usize;
    let mut sig_len_b = 0usize;
    let mut first_diff = Ordering::Equal;

    loop {
        let da = a.peek().copied().and_then(to_decimal_digit);
        let db = b.peek().copied().and_then(to_decimal_digit);
        match (da, db) {
            (Some(va), Some(vb)) => {
                let _ = a.next();
                let _ = b.next();
                sig_len_a += 1;
                sig_len_b += 1;
                if first_diff == Ordering::Equal && va != vb {
                    first_diff = va.cmp(&vb);
                }
            }
            (Some(_), None) => {
                let _ = a.next();
                sig_len_a += 1;
            }
            (None, Some(_)) => {
                let _ = b.next();
                sig_len_b += 1;
            }
            (None, None) => break,
        }
    }

    sig_len_a
        .cmp(&sig_len_b)
        .then(first_diff)
        .then_with(|| (raw_len_a + sig_len_a).cmp(&(raw_len_b + sig_len_b)))
}

fn compare_chars_case_insensitive(a: char, b: char) -> Ordering {
    if a == b {
        return Ordering::Equal;
    }
    let mut la = a.to_lowercase();
    let mut lb = b.to_lowercase();
    loop {
        match (la.next(), lb.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(xa), Some(xb)) => {
                let ord = xa.cmp(&xb);
                if ord != Ordering::Equal {
                    return ord;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sorts_page_filenames_naturally() {
        let mut names = vec!["10.png", "2.png", "1.png", "20.png", "03.png"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(names, vec!["1.png", "2.png", "03.png", "10.png", "20.png"]);
    }

    #[test]
    fn sorts_fullwidth_japanese_digits_naturally() {
        let mut chapters = vec!["第１０話", "第２話", "第１話", "第２０話", "第０３話"];
        chapters.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            chapters,
            vec!["第１話", "第２話", "第０３話", "第１０話", "第２０話"]
        );
    }

    #[test]
    fn sorts_chapters_case_insensitively_with_deterministic_tie_break() {
        let mut chapters = vec![
            "Chapitre 100",
            "chapitre 2",
            "Chapitre 10",
            "Chapitre 1",
            "CHAPITRE 2",
        ];
        chapters.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            chapters,
            vec![
                "Chapitre 1",
                "CHAPITRE 2",
                "chapitre 2",
                "Chapitre 10",
                "Chapitre 100",
            ]
        );
    }

    #[test]
    fn handles_leading_zeros_and_huge_numbers_beyond_u128() {
        let mut values = vec![
            "page_999999999999999999999999999999999999999999.jpg",
            "page_1000000000000000000000000000000000000000000.jpg",
            "page_002.jpg",
            "page_02.jpg",
            "page_2.jpg",
        ];
        values.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            values,
            vec![
                "page_2.jpg",
                "page_02.jpg",
                "page_002.jpg",
                "page_999999999999999999999999999999999999999999.jpg",
                "page_1000000000000000000000000000000000000000000.jpg",
            ]
        );
    }
}
