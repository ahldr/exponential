use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use exponential_org::{
    EditTarget, ExtractKind, MoveEndpoint, WriteCoordinator, extract_subtree, inline_subtree,
    read_revision,
};

fn check_roam(root: &Path, expected_file: &str, phase: &str) {
    let output = Command::new("nvim")
        .args(["--headless", "-u", "NONE", "-i", "NONE", "-l"])
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/org_roam_nvim_check.lua"
        ))
        .env("HOME", root)
        .env("XDG_CONFIG_HOME", root.join("config"))
        .env("XDG_CACHE_HOME", root.join("cache"))
        .env("XDG_DATA_HOME", root.join("data"))
        .env("XDG_STATE_HOME", root.join("xdg-state"))
        .env("XDG_CONFIG_DIRS", root.join("system-config"))
        .env("XDG_DATA_DIRS", root.join("system-data"))
        .env("TMPDIR", root)
        .env_remove("NVIM_APPNAME")
        .env_remove("VIMINIT")
        .env_remove("EXINIT")
        .env("ROAM_VAULT", fs::canonicalize(root.join("vault")).unwrap())
        .env("ROAM_DB", root.join(format!("{phase}.db")))
        .env("ROAM_MOVED_FILE", expected_file)
        .output()
        .expect("run Neovim with Org-roam on PATH");
    assert!(
        output.status.success(),
        "org-roam.nvim {phase} failed:\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
#[ignore = "requires pinned Neovim, plugins and Org parser"]
fn fresh_nvim_indexes_follow_cross_file_moves_and_conversions() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = std::env::temp_dir().join(format!("exp-roam-{}-{nanos}", std::process::id()));
    let vault = root.join("vault");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&vault).unwrap();
    fs::create_dir(root.join("state")).unwrap();
    let source = vault.join("source.org");
    let destination = vault.join("destination.org");
    let extracted = vault.join("extracted.org");
    fs::write(
        &source,
        "* Moved\n:PROPERTIES:\n:ID: move-id\n:ROAM_ALIASES: \"Moved alias\" Other\n:END:\n[[id:ref-id][Reference]]\n** Child\n:PROPERTIES:\n:ID: child-id\n:END:\n[[id:ref-id][Reference]]\n",
    )
    .unwrap();
    fs::write(
        &destination,
        "* Destination\n:PROPERTIES:\n:ID: dest-id\n:END:\n",
    )
    .unwrap();
    fs::write(
        vault.join("reference.org"),
        "* Reference\n:PROPERTIES:\n:ID: ref-id\n:END:\n[[id:move-id][Moved]]\n",
    )
    .unwrap();

    check_roam(&root, "source.org", "before");
    WriteCoordinator::new(root.join("state"))
        .move_subtree_checked(
            MoveEndpoint {
                path: &source,
                revision: read_revision(&source).unwrap().revision,
                target: EditTarget::Id("move-id"),
            },
            MoveEndpoint {
                path: &destination,
                revision: read_revision(&destination).unwrap().revision,
                target: EditTarget::Id("dest-id"),
            },
        )
        .unwrap();
    check_roam(&root, "destination.org", "moved");

    let current = fs::read_to_string(&destination).unwrap();
    let result = extract_subtree(
        &current,
        &current,
        EditTarget::Id("move-id"),
        ExtractKind::ContainerFile,
    )
    .unwrap();
    fs::write(&destination, result.source).unwrap();
    fs::write(&extracted, &result.extracted).unwrap();
    check_roam(&root, "extracted.org", "file");

    let current = fs::read_to_string(&destination).unwrap();
    let inlined = inline_subtree(
        &current,
        &current,
        EditTarget::Id("dest-id"),
        &result.extracted,
        &result.extracted,
    )
    .unwrap();
    fs::write(&destination, inlined).unwrap();
    fs::remove_file(extracted).unwrap();
    check_roam(&root, "destination.org", "inlined");
    fs::remove_dir_all(root).unwrap();
}
