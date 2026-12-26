use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use exponential_daemon::{MethodRegistry, WebServer, WebToken};

fn web_server() -> (WebServer, String) {
    let token = WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
    let server = WebServer::bind(
        "127.0.0.1:0".parse().unwrap(),
        token,
        MethodRegistry::with_builtins(),
    )
    .unwrap();
    (server, secret)
}

fn request(addr: SocketAddr, method: &str, path: &str, headers: &str) -> Vec<u8> {
    let mut stream = TcpStream::connect(addr).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\n{headers}Content-Length: 0\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).unwrap();
    response
}

fn split(response: &[u8]) -> (&str, &[u8]) {
    let marker = b"\r\n\r\n";
    let index = response
        .windows(marker.len())
        .position(|window| window == marker)
        .expect("response has header terminator");
    (
        std::str::from_utf8(&response[..index]).unwrap(),
        &response[index + marker.len()..],
    )
}

fn status(headers: &str) -> u16 {
    headers.split_whitespace().nth(1).unwrap().parse().unwrap()
}

fn get(addr: SocketAddr, path: &str) -> (String, Vec<u8>) {
    let response = request(addr, "GET", path, &format!("Host: {addr}\r\n"));
    let (headers, body) = split(&response);
    (headers.to_owned(), body.to_vec())
}

fn text(body: &[u8]) -> String {
    String::from_utf8(body.to_vec()).unwrap()
}

#[test]
fn bundled_shell_exposes_landmarks_icons_and_local_assets() {
    let (server, _) = web_server();
    let addr = server.local_addr();
    let (headers, body) = get(addr, "/");
    assert_eq!(status(&headers), 200);
    assert!(headers.contains("text/html; charset=utf-8"));
    assert!(headers.contains("no-store"));
    assert!(headers.contains("nosniff"));
    assert!(headers.contains("referrer-policy: no-referrer"));
    assert!(headers.contains("cross-origin-resource-policy: same-origin"));
    for directive in [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "form-action 'none'",
    ] {
        assert!(headers.contains(directive), "missing CSP {directive}");
    }
    assert!(!headers.contains("unsafe-inline"));
    assert!(!headers.contains("unsafe-eval"));

    let html = text(&body);
    assert!(html.starts_with("<!doctype html>"));
    assert!(html.contains("lang=\"en\""));
    for expected in [
        "class=\"exp-skip-link\"",
        "href=\"#main-content\"",
        "role=\"banner\"",
        "id=\"sidebar\"",
        "aria-label=\"Primary\"",
        "id=\"main-content\"",
        "id=\"view-header\"",
        "id=\"filter-bar\"",
        "id=\"stale\"",
        "role=\"alert\"",
        "id=\"connection-gate\"",
        "id=\"token\"",
        "id=\"connect\"",
        "id=\"status\"",
        "role=\"status\"",
        "id=\"reload\"",
        "id=\"view\"",
        "id=\"edit-title\"",
        "id=\"save-title\"",
        "id=\"tabs\"",
        "role=\"tablist\"",
        "id=\"peek-region\"",
        "id=\"palette-root\"",
        "id=\"modal-root\"",
        "id=\"toast-viewport\"",
        "id=\"live-polite\"",
        "aria-live=\"polite\"",
        "id=\"live-assertive\"",
        "aria-live=\"assertive\"",
        "src=\"/boot.js\"",
        "src=\"/safe-dom.js\"",
        "src=\"/dates.js\"",
        "src=\"/signals.js\"",
        "src=\"/controls.js\"",
        "src=\"/views.js\"",
        "src=\"/surfaces.js\"",
        "src=\"/dom.js\"",
        "src=\"/app.js\"",
        "href=\"/app.css\"",
        "id=\"drawer-scrim\"",
        "id=\"new-task-reason\"",
        "data-kind=\"stale\"",
    ] {
        assert!(html.contains(expected), "shell missing {expected}");
    }
    assert!(!html.contains("role=\"application\""));
    assert!(!html.contains("http://"));
    assert!(!html.contains("https://"));
    assert!(!html.contains(" style="));
    assert!(!html.contains("<style"));
    assert!(!html.contains(" onclick="));

    let required_icons = [
        "mark",
        "plus",
        "search",
        "help",
        "refresh",
        "inbox",
        "my-work",
        "triage",
        "views",
        "project",
        "goal",
        "cycle",
        "roadmap",
        "calendar",
        "note",
        "favorite",
        "clock",
        "archive",
        "settings",
        "chevron-up",
        "chevron-down",
        "chevron-left",
        "chevron-right",
        "arrow-left",
        "arrow-right",
        "more-horizontal",
        "filter",
        "sliders",
        "sort",
        "list",
        "board",
        "panel-left",
        "panel-right",
        "save-view",
        "close",
        "check",
        "drag-grip",
        "lock",
        "link",
        "external-link",
        "paperclip",
        "flag",
        "alert-triangle",
        "alert-circle",
        "info",
        "ban",
        "copy",
        "edit-pencil",
        "trash",
        "undo",
        "redo",
        "command",
        "keyboard",
        "wifi-off",
        "stale",
        "unfold",
        "fold",
        "file",
        "number",
        "save",
    ];
    for name in required_icons {
        assert!(
            html.contains(&format!("id=\"i-{name}\"")),
            "missing icon sprite symbol i-{name}"
        );
    }
    for glyph in [
        "glyph-triage",
        "glyph-backlog",
        "glyph-unstarted",
        "glyph-next",
        "glyph-started",
        "glyph-waiting",
        "glyph-completed",
        "glyph-canceled",
        "glyph-priority-none",
        "glyph-priority-low",
        "glyph-priority-medium",
        "glyph-priority-high",
    ] {
        assert!(html.contains(&format!("id=\"{glyph}\"")), "missing {glyph}");
    }
}

#[test]
fn bundled_assets_fonts_and_license_are_served_locally() {
    let (server, _) = web_server();
    let addr = server.local_addr();
    let (css_headers, css_body) = get(addr, "/app.css");
    assert_eq!(status(&css_headers), 200);
    assert!(css_headers.contains("text/css"));
    assert!(css_headers.contains("no-store"));
    assert!(css_headers.contains("nosniff"));
    assert!(css_headers.contains("referrer-policy: no-referrer"));
    assert!(css_headers.contains("cross-origin-resource-policy: same-origin"));
    assert!(css_headers.contains("default-src 'none'"));
    assert!(css_headers.contains("frame-ancestors 'none'"));
    let css = text(&css_body);
    for expected in [
        "@font-face",
        "url(\"/fonts/IBMPlexSans-Regular.woff2\")",
        "url(\"/fonts/IBMPlexSans-Medium.woff2\")",
        "url(\"/fonts/IBMPlexSans-SemiBold.woff2\")",
        "url(\"/fonts/IBMPlexMono-Regular.woff2\")",
        "url(\"/fonts/IBMPlexMono-Medium.woff2\")",
        "url(\"/fonts/IBMPlexMono-SemiBold.woff2\")",
        ":root",
        "data-theme=\"light\"",
        "data-density=\"dense\"",
        "prefers-reduced-motion",
        "prefers-contrast",
        "forced-colors",
        ".exp-skip-link",
        ".exp-visually-hidden",
        ".exp-topbar",
        ".exp-sidebar",
        ".exp-view-header",
        ".exp-filter-bar",
        ".exp-drawer-scrim",
        ".exp-task-row",
        ".exp-row-open",
        ".exp-board-column",
        ".exp-card",
        ".exp-peek",
        ".exp-detail",
        ".exp-picker",
        ".exp-palette",
        ".exp-toast",
        ".exp-banner",
        ".exp-state",
        ".exp-status-glyph",
        ".exp-priority-glyph",
        ".exp-label",
        ".exp-progress",
        ".exp-kbd",
    ] {
        assert!(css.contains(expected), "stylesheet missing {expected}");
    }
    assert!(!css.contains("http://"));
    assert!(!css.contains("https://"));
    assert!(!css.contains("backdrop-filter"));
    assert!(!css.contains("@import"));

    for (path, expected_type) in [
        ("/boot.js", "text/javascript"),
        ("/safe-dom.js", "text/javascript"),
        ("/dates.js", "text/javascript"),
        ("/signals.js", "text/javascript"),
        ("/controls.js", "text/javascript"),
        ("/views.js", "text/javascript"),
        ("/surfaces.js", "text/javascript"),
        ("/dom.js", "text/javascript"),
        ("/app.js", "text/javascript"),
    ] {
        let (headers, body) = get(addr, path);
        assert_eq!(status(&headers), 200, "{path}");
        assert!(headers.contains(expected_type), "{path} content type");
        assert!(headers.contains("no-store"), "{path} no-store");
        assert!(headers.contains("nosniff"), "{path} nosniff");
        assert!(
            headers.contains("referrer-policy: no-referrer"),
            "{path} referrer"
        );
        assert!(
            headers.contains("cross-origin-resource-policy: same-origin"),
            "{path} CORP"
        );
        assert!(headers.contains("font-src 'self'"), "{path} CSP");
        assert!(
            headers.contains("frame-ancestors 'none'"),
            "{path} frame CSP"
        );
        let source = text(&body);
        for forbidden in [
            "innerHTML",
            "outerHTML",
            "insertAdjacentHTML",
            "document.write",
            "eval(",
            "new Function",
            "http://",
            "https://",
        ] {
            assert!(!source.contains(forbidden), "{path} contains {forbidden}");
        }
    }

    for (path, minimum) in [
        ("/fonts/IBMPlexSans-Regular.woff2", 40_000usize),
        ("/fonts/IBMPlexSans-Medium.woff2", 40_000usize),
        ("/fonts/IBMPlexSans-SemiBold.woff2", 40_000usize),
        ("/fonts/IBMPlexMono-Regular.woff2", 40_000usize),
        ("/fonts/IBMPlexMono-Medium.woff2", 40_000usize),
        ("/fonts/IBMPlexMono-SemiBold.woff2", 40_000usize),
    ] {
        let response = request(addr, "GET", path, &format!("Host: {addr}\r\n"));
        let (headers, body) = split(&response);
        assert_eq!(status(headers), 200, "{path}");
        assert!(headers.contains("font/woff2"), "{path} content type");
        assert!(headers.contains("no-store"), "{path} no-store");
        assert!(headers.contains("nosniff"), "{path} nosniff");
        assert!(
            headers.contains("cross-origin-resource-policy: same-origin"),
            "{path} CORP"
        );
        assert!(body.len() >= minimum, "{path} size");
        assert_eq!(&body[..4], b"wOF2", "{path} WOFF2 magic");
    }

    let (license_headers, license_body) = get(addr, "/fonts/OFL.txt");
    assert_eq!(status(&license_headers), 200);
    assert!(license_headers.contains("text/plain"));
    let license = text(&license_body);
    assert!(license.contains("SIL Open Font License"));
    assert!(license.contains("Reserved Font Name"));

    let (notice_headers, notice_body) = get(addr, "/fonts/NOTICE.txt");
    assert_eq!(status(&notice_headers), 200);
    let notice = text(&notice_body);
    assert!(notice.contains("IBM Plex Sans"));
    assert!(notice.contains("IBM Plex Mono"));
    assert!(notice.contains("6.4.1"));

    for missing in [
        "/fonts/NotAFont.ttf",
        "/fonts/IBMPlexSans.ttf",
        "/fonts/IBMPlexMono.ttf",
    ] {
        let (missing_headers, _) = get(addr, missing);
        assert_eq!(status(&missing_headers), 404, "{missing}");
    }
}

#[test]
fn shell_routes_serve_the_app_and_unknown_or_traversal_paths_stay_404() {
    let (server, _) = web_server();
    let addr = server.local_addr();
    for path in [
        "/my-work",
        "/triage",
        "/tasks",
        "/tasks/0195a3c0-0000-7000-8000-000000000001",
        "/keys/EXP-1",
        "/projects/0195a3c0-0000-7000-8000-000000000002",
        "/views/board",
        "/tags/ops",
        "/search",
        "/settings",
    ] {
        let (headers, body) = get(addr, path);
        assert_eq!(status(&headers), 200, "{path}");
        assert!(headers.contains("text/html"), "{path}");
        assert!(headers.contains("frame-ancestors 'none'"), "{path}");
        assert!(text(&body).contains("id=\"main-content\""), "{path}");
    }
    for path in [
        "/unknown",
        "/api",
        "/tasks/",
        "/tasks/a/b",
        "/keys/",
        "/../Cargo.toml",
        "/fonts/../app.js",
    ] {
        let (headers, _) = get(addr, path);
        assert_eq!(status(&headers), 404, "{path}");
    }
    let foreign = request(addr, "GET", "/", "Host: localhost\r\n");
    let (headers, _) = split(&foreign);
    assert_eq!(status(headers), 403);
}
