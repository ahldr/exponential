use std::env;
use std::fs;
use std::path::Path;
use std::process::Command;

fn notify_web_sources(path: &Path) {
    for entry in fs::read_dir(path).expect("read web sources") {
        let path = entry.expect("read web source").path();
        let name = path.file_name().unwrap().to_string_lossy();
        if path.is_dir() {
            if name == "node_modules" {
                continue;
            }
            notify_web_sources(&path);
            continue;
        }
        if matches!(name.as_ref(), "package.json" | "package-lock.json")
            || (matches!(
                path.extension().and_then(|ext| ext.to_str()),
                Some("js" | "mjs" | "jsx")
            ) && !name.contains(".test.")
                && !name.starts_with("perf_browser.")
                && !name.starts_with("browser_verify.")
                && name != "web_journey_driver.js")
        {
            println!("cargo:rerun-if-changed={}", path.display());
        }
    }
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=../../flake.nix");
    println!("cargo:rerun-if-changed=../../flake.lock");
    let web = Path::new("web");
    notify_web_sources(web);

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
