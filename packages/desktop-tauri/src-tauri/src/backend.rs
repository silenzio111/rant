use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::Duration,
};

use serde_json::Value;

pub struct BackendHome(pub PathBuf);

pub fn backend_home() -> io::Result<PathBuf> {
    let user_home =
        PathBuf::from(env::var_os("HOME").ok_or_else(|| io::Error::other("HOME is unavailable"))?)
            .canonicalize()?;
    resolve_backend_home(&user_home, env::var_os("ANTUMI_HOME").as_deref())
}

pub fn resolve_backend_home(
    user_home: &Path,
    configured: Option<&std::ffi::OsStr>,
) -> io::Result<PathBuf> {
    let path = configured
        .map(PathBuf::from)
        .unwrap_or_else(|| user_home.join(".rant"));
    if !path.is_absolute() {
        return Err(io::Error::other("ANTUMI_HOME must be an absolute path"));
    }
    match path.canonicalize() {
        Ok(path) => Ok(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(path),
        Err(error) => Err(error),
    }
}

fn starter(backend: &Path, home: &Path) -> Command {
    let mut command = Command::new(backend.join("node"));
    command
        .arg(backend.join("rant-start.mjs"))
        .env("ANTUMI_HOME", home)
        .env_remove("ELECTRON_RUN_AS_NODE")
        .env_remove("NODE_OPTIONS")
        .stdin(Stdio::null());
    command
}

pub fn start_backend(backend: &Path, home: &Path) -> io::Result<PathBuf> {
    let output = starter(backend, home).output()?;
    if output.status.success() {
        return home.canonicalize();
    }
    let details = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let message = if details.is_empty() {
        "无法准备 Rant 数据目录。".to_string()
    } else {
        details
    };
    Err(io::Error::other(message))
}

pub fn schedule_daemon_maintenance(backend: PathBuf, home: PathBuf) {
    let interval = Duration::from_secs(5 * 60);
    #[cfg(feature = "ui-smoke")]
    let interval = if env::var("RANT_TEST_DAEMON_MAINTENANCE").as_deref() == Ok("1") {
        Duration::from_secs(1)
    } else {
        interval
    };
    thread::spawn(move || loop {
        thread::sleep(interval);
        match starter(&backend, &home).arg("--maintain-daemon").output() {
            Ok(output) if output.status.success() => {}
            Ok(output) => eprintln!("[rant-backend] {}", String::from_utf8_lossy(&output.stderr).trim()),
            Err(error) => eprintln!("[rant-backend] {error}"),
        }
    });
}

pub fn read_endpoint(home: &Path) -> Option<Value> {
    let raw = fs::read(home.join("core.json")).ok()?;
    let endpoint: Value = serde_json::from_slice(&raw).ok()?;
    if !endpoint["runtime"].is_null()
        || !endpoint["port"]
            .as_u64()
            .is_some_and(|port| port > 0 && port <= u64::from(u16::MAX))
        || !endpoint["token"]
            .as_str()
            .is_some_and(|token| !token.is_empty())
        || endpoint["pid"].as_u64().is_none()
        || endpoint["protocolVersion"].as_u64().is_none()
    {
        return None;
    }
    Some(endpoint)
}

#[cfg(test)]
mod tests {
    use super::resolve_backend_home;
    use std::{
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
        time::{SystemTime, UNIX_EPOCH},
    };

    fn test_home() -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock is after Unix epoch")
            .as_nanos();
        std::env::temp_dir().join(format!(
            "rant-home-{}-{stamp}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ))
    }

    #[test]
    fn defaults_to_rant_home() {
        let user_home = test_home();
        let home = resolve_backend_home(&user_home, None).expect("resolve default home");

        assert_eq!(home, user_home.join(".rant"));
        assert!(!user_home.exists());
    }

    #[test]
    fn uses_configured_home() {
        let user_home = test_home();
        let configured = user_home.join(".rant-dev");
        let home = resolve_backend_home(&user_home, Some(configured.as_os_str()))
            .expect("resolve configured home");

        assert_eq!(home, configured);
        assert!(!user_home.exists());
    }

    #[test]
    fn rejects_relative_configured_home() {
        let user_home = test_home();

        assert!(resolve_backend_home(&user_home, Some(std::ffi::OsStr::new("relative"))).is_err());
        assert!(!user_home.exists());
    }
}
