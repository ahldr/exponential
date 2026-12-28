use std::env;
use std::fs;
use std::path::Path;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=../../flake.nix");
    println!("cargo:rerun-if-changed=../../flake.lock");
    let web = Path::new("web");
    for entry in fs::read_dir(web).expect("read web sources") {
        let path = entry.expect("read web source").path();
        let name = path.file_name().unwrap().to_string_lossy();
        if matches!(name.as_ref(), "package.json" | "package-lock.json")
            || (matches!(
                path.extension().and_then(|ext| ext.to_str()),
                Some("js" | "mjs" | "jsx")
            ) && !name.contains(".test.")
                && !name.starts_with("perf_browser.")
                && name != "web_journey_driver.js")
        {
            println!("cargo:rerun-if-changed={}", path.display());
        }
    }

    let out = env::var_os("OUT_DIR").expect("Cargo sets OUT_DIR");
    let status = Command::new("node")
        .arg(web.join("build-web.mjs"))
        .arg(out)
        .args(["app", "client"])
        .status()
        .expect("run the pinned web builder with `nix develop -c cargo ...`");
    assert!(
        status.success(),
        "web builder failed ({status}); build inside `nix develop`"
    );
}
