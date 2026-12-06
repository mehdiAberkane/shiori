use std::cmp::Ordering;

/// Compares two strings in human/natural order (e.g. `"2.png" < "10.png"`,
/// `"Chapter 2" < "Chapter 10"`), case-insensitively first, with a deterministic
/// tie-breaker on exact bytes so total ordering is guaranteed.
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
                if ca.is_ascii_digit() && cb.is_ascii_digit() {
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

fn compare_numeric_runs<I>(
    a: &mut std::iter::Peekable<I>,
    b: &mut std::iter::Peekable<I>,
) -> Ordering
where
    I: Iterator<Item = char>,
{
    let mut raw_len_a = 0usize;
    let mut sig_a = String::new();
    while let Some(&ch) = a.peek() {
        if !ch.is_ascii_digit() {
            break;
        }
        let _ = a.next();
        raw_len_a += 1;
        if ch != '0' || !sig_a.is_empty() {
            sig_a.push(ch);
        }
    }

    let mut raw_len_b = 0usize;
    let mut sig_b = String::new();
    while let Some(&ch) = b.peek() {
        if !ch.is_ascii_digit() {
            break;
        }
        let _ = b.next();
        raw_len_b += 1;
        if ch != '0' || !sig_b.is_empty() {
            sig_b.push(ch);
        }
    }

    sig_a
        .len()
        .cmp(&sig_b.len())
        .then_with(|| sig_a.cmp(&sig_b))
        .then_with(|| raw_len_a.cmp(&raw_len_b))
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
