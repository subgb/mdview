use crate::session::same_path;
use serde::Deserialize;
use std::{
    fs::{self, File},
    io::{self, Write},
    path::Path,
};

#[derive(Deserialize)]
#[serde(tag = "format", content = "html", rename_all = "lowercase")]
pub enum Export {
    Markdown,
    Html(String),
}

impl Export {
    pub fn suggested_name(&self, source: &Path) -> String {
        let stem = source.file_stem().unwrap_or_default().to_string_lossy();
        match self {
            Self::Markdown => format!("{stem} - Copy.md"),
            Self::Html(_) => format!("{stem}.html"),
        }
    }

    pub fn write_to(&self, source: &Path, destination: &Path) -> io::Result<()> {
        let same_file = same_path(source, destination)
            || fs::canonicalize(source).ok().zip(fs::canonicalize(destination).ok())
                .is_some_and(|(a, b)| same_path(&a, &b));
        if same_file {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "Choose a file name different from the original."));
        }

        let parent = destination.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let mut temp = tempfile::NamedTempFile::new_in(parent)?;
        match self {
            Self::Markdown => { io::copy(&mut File::open(source)?, &mut temp)?; }
            Self::Html(html) => temp.write_all(html.as_bytes())?,
        }
        temp.flush()?;
        temp.as_file().sync_all()?;
        temp.persist(destination)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_source_bytes_and_leaves_existing_files_intact_on_error() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("原文.markdown");
        let destination = dir.path().join(Export::Markdown.suggested_name(&source));
        let bytes = b"\xff\xfe#\x00 \x00M\x00\r\x00\n\x00";
        fs::write(&source, bytes).unwrap();
        Export::Markdown.write_to(&source, &destination).unwrap();
        assert_eq!(fs::read(&destination).unwrap(), bytes);

        let html = Export::Html("<!doctype html><p>原文</p>".into());
        assert!(html.write_to(&source, &source).is_err());
        assert_eq!(fs::read(&source).unwrap(), bytes);
        fs::remove_file(&source).unwrap();
        assert!(Export::Markdown.write_to(&source, &destination).is_err());
        assert_eq!(fs::read(&destination).unwrap(), bytes);

        let page = dir.path().join(html.suggested_name(&source));
        html.write_to(&source, &page).unwrap();
        assert_eq!(fs::read_to_string(page).unwrap(), "<!doctype html><p>原文</p>");
    }
}
