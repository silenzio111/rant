use std::{
    fs, io,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

pub fn directory(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(feature = "ui-smoke")]
    if let Some(path) = std::env::var_os("RANT_TEST_DOWNLOAD_DIR") {
        return Some(PathBuf::from(path));
    }
    app.path().download_dir().ok().map(|path| path.join("Rant"))
}

pub fn filename(suggested: &str) -> String {
    let mut safe = String::new();
    for character in suggested.rsplit(['/', '\\']).next().unwrap_or("").chars() {
        if safe.len() + character.len_utf8() > 220 {
            break;
        }
        if !character.is_control() {
            safe.push(character);
        }
    }
    let safe = safe.trim().trim_start_matches('.');
    if safe.is_empty() {
        return "download".into();
    }
    safe.into()
}

pub fn move_into_place(partial: &Path, target: &Path) -> io::Result<PathBuf> {
    let directory = target
        .parent()
        .ok_or_else(|| io::Error::other("Missing download directory"))?;
    let stem = target.file_stem().unwrap_or_default().to_string_lossy();
    let extension = target
        .extension()
        .map(|ext| format!(".{}", ext.to_string_lossy()))
        .unwrap_or_default();
    for number in 0..10_000 {
        let path = if number == 0 {
            target.to_owned()
        } else {
            directory.join(format!("{stem} ({number}){extension}"))
        };
        match fs::hard_link(partial, &path) {
            Ok(()) => return Ok(path),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::other("Too many downloads with the same name"))
}
