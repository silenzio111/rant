use std::{
    collections::BTreeMap,
    env, fs, io,
    path::{Path, PathBuf},
    time::SystemTime,
};

use rusty_leveldb::{Options, DB};
use serde_json::Value;

const DESKTOP_KEYS: &[&str] = &[
    "antumi.preferences",
    "antumi.composer-drafts",
    "antumi.agent-profile-drafts",
    "antumi.unsaved-edits",
    "antumi.inbox-seen",
    "antumi.inbox-investigation-projects",
];
const MAX_SNAPSHOT: u64 = 128 * 1024 * 1024;
const MAX_VALUE: usize = 2 * 1024 * 1024;
const MARKER: &str = "antumi.migration.legacy-desktop";

fn database_files(directory: &Path) -> io::Result<BTreeMap<String, (u64, SystemTime)>> {
    let mut files = BTreeMap::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let Some(name) = entry.file_name().into_string().ok() else {
            continue;
        };
        let numbered = |number: &str| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit());
        let selected = name == "CURRENT"
            || name.strip_prefix("MANIFEST-").is_some_and(numbered)
            || name.split_once('.').is_some_and(|(number, extension)| {
                numbered(number) && matches!(extension, "ldb" | "sst" | "log")
            });
        if selected && entry.file_type()?.is_file() {
            let metadata = entry.metadata()?;
            files.insert(name, (metadata.len(), metadata.modified()?));
        }
    }
    Ok(files)
}

fn decode_string(value: &[u8]) -> Option<String> {
    let (&encoding, bytes) = value.split_first()?;
    match encoding {
        0 if bytes.len() % 2 == 0 => {
            let units: Vec<_> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
            String::from_utf16(&units).ok()
        }
        1 => Some(bytes.iter().copied().map(char::from).collect()),
        _ => None,
    }
}

fn chromium_key(key: &str) -> Vec<u8> {
    [b"_file://\0\x01".as_slice(), key.as_bytes()].concat()
}

fn desktop_settings(directory: &Path) -> io::Result<BTreeMap<&'static str, String>> {
    let files = database_files(directory)?;
    if !files.contains_key("CURRENT")
        || files.values().try_fold(0_u64, |total, (size, _)| total.checked_add(*size)).is_none_or(|total| total > MAX_SNAPSHOT)
    {
        return Err(io::Error::other("Invalid Antumi desktop storage"));
    }
    let copy = tempfile::Builder::new().prefix("rant-desktop-profile-").tempdir()?;
    for name in files.keys() {
        fs::copy(directory.join(name), copy.path().join(name))?;
    }
    if files != database_files(directory)? {
        return Err(io::Error::other("Antumi desktop storage changed while being read"));
    }
    let options = Options { create_if_missing: false, ..Options::default() };
    let mut database = DB::open(copy.path(), options).map_err(|_| io::Error::other("Cannot read Antumi desktop storage"))?;
    Ok(DESKTOP_KEYS.iter().filter_map(|&key| {
        let bytes = database.get(&chromium_key(key))?;
        if bytes.len() > MAX_VALUE {
            return None;
        }
        let raw = decode_string(&bytes)?;
        let value = serde_json::from_str::<Value>(&raw).ok()?;
        value.is_object().then_some((key, raw))
    }).collect())
}

fn legacy_directory(home: &Path) -> Option<PathBuf> {
    #[cfg(feature = "ui-smoke")]
    if let Some(path) = env::var_os("RANT_TEST_ANTUMI_PROFILE") {
        return Some(PathBuf::from(path));
    }
    let user = PathBuf::from(env::var_os("HOME")?).canonicalize().ok()?;
    (home == user.join(".rant")).then(|| user.join("Library/Application Support/Antumi/Local Storage/leveldb"))
}

pub fn initialization_script(home: &Path) -> Option<String> {
    let directory = legacy_directory(home)?;
    if !directory.join("CURRENT").is_file() {
        return None;
    }
    let values = match desktop_settings(&directory) {
        Ok(values) => values,
        Err(error) => {
            eprintln!("[rant-profile] {error}");
            return None;
        }
    };
    if values.is_empty() {
        return None;
    }
    let values = serde_json::to_string(&values).ok()?;
    Some(format!(r#"(() => {{
        if (location.protocol !== 'tauri:' || location.hostname !== 'localhost') return
        try {{
            if (localStorage.getItem('{MARKER}') !== null) return
            for (const [key, value] of Object.entries({values})) {{
                if (localStorage.getItem(key) === null) localStorage.setItem(key, value)
            }}
            localStorage.setItem('{MARKER}', '1')
        }} catch {{}}
    }})()"#))
}

#[cfg(test)]
mod tests {
    use super::{chromium_key, desktop_settings, Options, DB};

    #[test]
    fn reads_only_desktop_records_from_the_packaged_origin() {
        let source = tempfile::tempdir().unwrap();
        let mut database = DB::open(source.path(), Options::default()).unwrap();
        database.put(&chromium_key("antumi.preferences"), b"\x01{\"language\":\"en\"}").unwrap();
        let drafts = r#"{"test":{"text":"备忘"}}"#;
        let encoded: Vec<_> = std::iter::once(0).chain(drafts.encode_utf16().flat_map(u16::to_le_bytes)).collect();
        database.put(&chromium_key("antumi.composer-drafts"), &encoded).unwrap();
        database.put(b"_https://example.invalid\0\x01antumi.preferences", b"\x01{}").unwrap();
        database.put(&chromium_key("sample.token"), b"\x01{\"ignored\":true}").unwrap();
        database.flush().unwrap();
        let records = desktop_settings(source.path()).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records["antumi.preferences"], r#"{"language":"en"}"#);
        assert_eq!(records["antumi.composer-drafts"], drafts);
    }
}
