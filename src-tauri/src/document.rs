use serde::Serialize;
use std::{fs, io::{self, Write}, path::Path};

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Document {
    Ready { text: String },
    Missing,
    Error { message: String, retryable: bool },
}

pub fn io_message(error: &io::Error) -> String {
    match error.raw_os_error() {
        Some(code) => format!("{} (OS error {code})", error.kind()),
        None => error.to_string(),
    }
}

pub fn read(path: &Path) -> Document {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Document::Missing,
        Err(error) => return Document::Error { message: io_message(&error), retryable: true },
    };
    match decode(&bytes) {
        Ok((text, _)) => Document::Ready { text },
        Err(message) => Document::Error { message: message.into(), retryable: false },
    }
}

enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16 { little_endian: bool },
}

fn decode(bytes: &[u8]) -> Result<(String, Encoding), &'static str> {
    let invalid = "Use UTF-8 or UTF-16 with a byte order mark.";
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        let little_endian = bytes[0] == 0xff;
        let mut pairs = bytes[2..].chunks_exact(2);
        let units: Vec<_> = pairs.by_ref().map(|pair| {
            if little_endian { u16::from_le_bytes([pair[0], pair[1]]) }
            else { u16::from_be_bytes([pair[0], pair[1]]) }
        }).collect();
        if !pairs.remainder().is_empty() {
            return Err("The UTF-16 file is incomplete.");
        }
        Ok((String::from_utf16(&units).map_err(|_| invalid)?, Encoding::Utf16 { little_endian }))
    } else {
        let (content, encoding) = match bytes.strip_prefix(&[0xef, 0xbb, 0xbf]) {
            Some(content) => (content, Encoding::Utf8Bom),
            None => (bytes, Encoding::Utf8),
        };
        Ok((std::str::from_utf8(content).map_err(|_| invalid)?.to_owned(), encoding))
    }
}

fn write_encoded(mut file: impl Write, text: &str, encoding: Encoding) -> io::Result<()> {
    match encoding {
        Encoding::Utf8 => file.write_all(text.as_bytes()),
        Encoding::Utf8Bom => {
            file.write_all(&[0xef, 0xbb, 0xbf])?;
            file.write_all(text.as_bytes())
        }
        Encoding::Utf16 { little_endian } => {
            let mut output = io::BufWriter::new(file);
            output.write_all(if little_endian { &[0xff, 0xfe] } else { &[0xfe, 0xff] })?;
            for unit in text.encode_utf16() {
                output.write_all(&if little_endian { unit.to_le_bytes() } else { unit.to_be_bytes() })?;
            }
            output.flush()
        }
    }
}

fn preserve_line_endings(mut original: &str, draft: &str) -> String {
    if !original.contains('\r') {
        return draft.to_owned();
    }
    let mut old = Vec::new();
    while let Some(break_at) = original.find(['\r', '\n']) {
        let break_end = break_at + if original[break_at..].starts_with("\r\n") { 2 } else { 1 };
        old.push((&original[..break_at], &original[break_at..break_end]));
        original = &original[break_end..];
    }
    let default_ending = old[0].1;
    old.push((original, ""));
    let new: Vec<_> = draft.split('\n').collect();
    let prefix = old.iter().zip(&new).take_while(|((line, _), next)| line == *next).count();
    let suffix = old[prefix..].iter().rev().zip(new[prefix..].iter().rev())
        .take_while(|((line, _), next)| line == *next).count();
    let mut text = String::with_capacity(draft.len());
    for (index, line) in new.iter().enumerate() {
        text.push_str(line);
        if index + 1 == new.len() {
            break;
        }
        let ending = if old.len() == new.len() || index < prefix {
            old[index].1
        } else if index >= new.len() - suffix {
            old[old.len() - (new.len() - index)].1
        } else {
            default_ending
        };
        text.push_str(if ending.is_empty() { default_ending } else { ending });
    }
    text
}

pub fn write_edit(path: &Path, expected: &str, draft: &str) -> io::Result<String> {
    let changed = || io::Error::other("The file changed on disk.");
    // Follow a symlink to the original so an edit never replaces the link itself.
    let target = fs::canonicalize(path)?;
    let original = fs::read(&target)?;
    let (text, encoding) = decode(&original).map_err(|_| changed())?;
    if text != expected {
        return Err(changed());
    }
    let updated = preserve_line_endings(&text, draft);
    if updated == text {
        return Ok(updated);
    }
    let permissions = fs::metadata(&target)?.permissions();
    if permissions.readonly() {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "The file is read-only."));
    }
    let mut temp = tempfile::NamedTempFile::new_in(target.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
    write_encoded(&mut temp, &updated, encoding)?;
    temp.as_file().set_permissions(permissions)?;
    temp.as_file().sync_all()?;
    if fs::canonicalize(path)? != target || fs::read(&target)? != original {
        return Err(changed());
    }
    temp.persist(target)?;
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_bom_and_recovers_after_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.md");
        assert_eq!(read(&path), Document::Missing);
        fs::write(&path, [0xff, 0xfe, 0x87, 0x65]).unwrap();
        assert_eq!(read(&path), Document::Ready { text: "文".into() });
        fs::remove_file(&path).unwrap();
        assert_eq!(read(&path), Document::Missing);
        fs::write(&path, "\u{feff}新内容").unwrap();
        assert_eq!(read(&path), Document::Ready { text: "新内容".into() });
    }

    #[test]
    fn edits_preserve_bom_and_line_endings_and_do_not_overwrite_external_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("draft.md");
        let mut original = Vec::new();
        write_encoded(&mut original, "第一行\r\nSecond\nLast", Encoding::Utf16 { little_endian: false }).unwrap();
        fs::write(&path, &original).unwrap();
        let saved = write_edit(&path, "第一行\r\nSecond\nLast", "第一行\nChanged 😀\nLast").unwrap();
        assert_eq!(saved, "第一行\r\nChanged 😀\nLast");
        let file = fs::read(&path).unwrap();
        assert!(file.starts_with(&[0xfe, 0xff]));
        assert_eq!(read(&path), Document::Ready { text: saved });

        assert!(write_edit(&path, "stale text", "Overwritten").is_err());
        assert_eq!(fs::read(&path).unwrap(), file);
        fs::remove_file(&path).unwrap();
        assert!(write_edit(&path, "stale text", "Recreated").is_err());
        assert!(!path.exists());
    }
}
