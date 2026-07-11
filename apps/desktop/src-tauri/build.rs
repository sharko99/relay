fn main() {
    #[cfg(target_os = "macos")]
    build_ai_sidecar();
    tauri_build::build()
}

/// Compile the Swift Foundation Models sidecar on macOS. Failures are
/// non-fatal — the app simply reports AI features as unavailable.
#[cfg(target_os = "macos")]
fn build_ai_sidecar() {
    use std::process::Command;

    let manifest = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    let src = format!("{manifest}/sidecars/relay-ai/main.swift");
    let out_dir = format!("{manifest}/sidecars/bin");
    let out = format!("{out_dir}/relay-ai");

    println!("cargo:rerun-if-changed={src}");
    let _ = std::fs::create_dir_all(&out_dir);

    match Command::new("swiftc").args(["-O", &src, "-o", &out]).status() {
        Ok(status) if status.success() => {}
        Ok(_) => println!("cargo:warning=relay-ai sidecar failed to compile; AI features disabled"),
        Err(_) => println!("cargo:warning=swiftc not found; AI features disabled"),
    }
}
