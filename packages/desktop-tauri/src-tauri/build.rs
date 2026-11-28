fn main() {
    assert_eq!(
        std::env::var("CARGO_CFG_TARGET_OS").as_deref(),
        Ok("macos"),
        "Rant desktop supports macOS only"
    );
    println!("cargo:rerun-if-env-changed=RANT_UPDATE_REPO");
    tauri_build::build();
}
