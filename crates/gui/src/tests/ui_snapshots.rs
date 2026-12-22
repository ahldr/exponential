use egui_kittest::{SnapshotOptions, SnapshotResults};

use super::{FIXTURE, Harness, app_from_org, egui, press_leader_view, theme};

#[test]
fn visual_snapshots() {
    let mut harness = Harness::builder()
        .with_size([1120.0, 760.0])
        .with_pixels_per_point(1.0)
        .build_state(
            |ctx, app| {
                theme::configure_fonts(ctx);
                app.show(ctx);
            },
            app_from_org(FIXTURE),
        );
    harness.run();

    let options = SnapshotOptions::new().threshold(0.1);
    let mut results = SnapshotResults::new();
    results.add(harness.try_snapshot_options("backlog", &options));

    press_leader_view(&mut harness, egui::Key::Num5);
    results.add(harness.try_snapshot_options("board", &options));

    harness.press_key(egui::Key::Slash);
    harness.run();
    harness
        .input_mut()
        .events
        .push(egui::Event::Text("First".into()));
    harness.run();
    results.add(harness.try_snapshot_options("board-search", &options));
}
