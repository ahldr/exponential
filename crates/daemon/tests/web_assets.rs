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
        "manifest-src 'self'",
        "worker-src 'self'",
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
        "src=\"/fields.js\"",
        "src=\"/bulk.js\"",
        "src=\"/signals.js\"",
        "src=\"/controls.js\"",
        "src=\"/views.js\"",
        "src=\"/surfaces.js\"",
        "src=\"/conflicts.js\"",
        "src=\"/remap.js\"",
        "src=\"/dom.js\"",
        "src=\"/workspace.js\"",
        "src=\"/dispatcher.js\"",
        "src=\"/drafts.js\"",
        "src=\"/history.js\"",
        "src=\"/composer.js\"",
        "id=\"drafts-section\"",
        "id=\"drafts-list\"",
        "id=\"draft-storage-status\"",
        "id=\"history-undo\"",
        "id=\"history-redo\"",
        "id=\"history-undo-reason\"",
        "id=\"history-redo-reason\"",
        "id=\"history-feedback\"",
        "href=\"/favicon.ico\"",
        "src=\"/pwa-policy.js\"",
        "src=\"/pwa.js\"",
        "src=\"/export.js\"",
        "src=\"/app.js\"",
        "id=\"export-csv\"",
        "id=\"export-markdown\"",
        "id=\"export-warning\"",
        "Exports leave the protected vault",
        "href=\"/app.css\"",
        "name=\"theme-color\"",
        "rel=\"manifest\" href=\"/manifest.webmanifest\"",
        "rel=\"icon\" type=\"image/svg+xml\" href=\"/icons/icon.svg\"",
        "id=\"drawer-scrim\"",
        "id=\"new-task-reason\"",
        "id=\"conflicts-nav\"",
        "id=\"conflicts-count\"",
        "href=\"/conflicts\"",
        "data-kind=\"stale\"",
    ] {
        assert!(html.contains(expected), "shell missing {expected}");
    }
    assert_eq!(
        html.matches("src=\"/workspace.js\"").count(),
        1,
        "workspace script tag must appear once"
    );
    assert_eq!(
        html.matches("src=\"/conflicts.js\"").count(),
        1,
        "conflicts script tag must appear once"
    );
    assert_eq!(
        html.matches("src=\"/remap.js\"").count(),
        1,
        "remap script tag must appear once"
    );
    assert_eq!(
        html.matches("src=\"/dispatcher.js\"").count(),
        1,
        "dispatcher script tag must appear once"
    );
    assert_eq!(
        html.matches("src=\"/drafts.js\"").count(),
        1,
        "drafts script tag must appear once"
    );
    assert_eq!(
        html.matches("src=\"/history.js\"").count(),
        1,
        "history script tag must appear once"
    );
    assert_eq!(
        html.matches("src=\"/fields.js\"").count(),
        1,
        "fields script tag must appear once"
    );
    assert_eq!(
        html.matches("src=\"/bulk.js\"").count(),
        1,
        "bulk script tag must appear once"
    );
    assert_eq!(
        html.matches("src=\"/composer.js\"").count(),
        1,
        "composer script tag must appear once"
    );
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
        ".exp-icon-btn[aria-disabled=\"true\"]",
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
        ("/fields.js", "text/javascript"),
        ("/bulk.js", "text/javascript"),
        ("/signals.js", "text/javascript"),
        ("/controls.js", "text/javascript"),
        ("/views.js", "text/javascript"),
        ("/surfaces.js", "text/javascript"),
        ("/conflicts.js", "text/javascript"),
        ("/remap.js", "text/javascript"),
        ("/dom.js", "text/javascript"),
        ("/workspace.js", "text/javascript"),
        ("/dispatcher.js", "text/javascript"),
        ("/drafts.js", "text/javascript"),
        ("/history.js", "text/javascript"),
        ("/composer.js", "text/javascript"),
        ("/pwa-policy.js", "text/javascript"),
        ("/pwa.js", "text/javascript"),
        ("/export.js", "text/javascript"),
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
        ("/fonts/IBMPlexSans-Regular.woff2", 10_000usize),
        ("/fonts/IBMPlexSans-Medium.woff2", 10_000usize),
        ("/fonts/IBMPlexSans-SemiBold.woff2", 10_000usize),
        ("/fonts/IBMPlexMono-Regular.woff2", 10_000usize),
        ("/fonts/IBMPlexMono-Medium.woff2", 10_000usize),
        ("/fonts/IBMPlexMono-SemiBold.woff2", 10_000usize),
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
    assert!(notice.contains("Exponential Sans"));
    assert!(notice.contains("Exponential Mono"));
    assert!(notice.contains("Reserved Font Name"));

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
        "/inbox",
        "/conflicts",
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

#[test]
fn pwa_manifest_icons_and_notice_are_bundled_locally_without_remote_assets() {
    let (server, _) = web_server();
    let addr = server.local_addr();
    let (headers, body) = get(addr, "/manifest.webmanifest");
    assert_eq!(status(&headers), 200);
    assert!(headers.contains("application/manifest+json"));
    assert!(headers.contains("no-store"));
    assert!(headers.contains("nosniff"));
    assert!(headers.contains("referrer-policy: no-referrer"));
    assert!(headers.contains("cross-origin-resource-policy: same-origin"));
    assert!(headers.contains("default-src 'none'"));
    assert!(headers.contains("manifest-src 'self'"));
    assert!(headers.contains("worker-src 'self'"));
    assert!(headers.contains("frame-ancestors 'none'"));
    assert!(!headers.contains("unsafe-inline"));
    assert!(!headers.contains("unsafe-eval"));

    let manifest: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(manifest["id"], "/");
    assert_eq!(manifest["start_url"], "/");
    assert_eq!(manifest["scope"], "/");
    assert_eq!(manifest["display"], "standalone");
    assert_eq!(manifest["theme_color"], "#0B0D11");
    assert_eq!(manifest["background_color"], "#0B0D11");
    assert!(manifest["name"].as_str().unwrap().contains("Exponential"));
    assert!(
        manifest["short_name"]
            .as_str()
            .unwrap()
            .contains("Exponential")
    );
    let serialized = text(&body);
    assert!(!serialized.contains("http://"));
    assert!(!serialized.contains("https://"));
    assert!(!serialized.contains("token"));
    let icons = manifest["icons"].as_array().unwrap();
    assert!(icons.len() >= 4);
    let mut sizes = Vec::new();
    let mut purposes = Vec::new();
    for icon in icons {
        let src = icon["src"].as_str().unwrap();
        assert!(
            src.starts_with("/icons/"),
            "icon outside bundled icon dir: {src}"
        );
        let expected_type = icon["type"].as_str().unwrap();
        let (icon_headers, icon_body) = get(addr, src);
        assert_eq!(status(&icon_headers), 200, "{src}");
        assert!(icon_headers.contains(expected_type), "{src} type");
        assert!(icon_headers.contains("no-store"), "{src} no-store");
        assert!(icon_headers.contains("nosniff"), "{src} nosniff");
        assert!(icon_headers.contains("default-src 'none'"), "{src} CSP");
        assert!(icon_headers.contains("worker-src 'self'"), "{src} CSP");
        assert!(!icon_headers.contains("unsafe-inline"), "{src} CSP");
        assert!(icon_body.len() > 100, "{src} non-empty");
        if expected_type == "image/png" {
            assert_eq!(&icon_body[..8], b"\x89PNG\r\n\x1a\n", "{src} PNG magic");
            let width = u32::from_be_bytes(icon_body[16..20].try_into().unwrap());
            let height = u32::from_be_bytes(icon_body[20..24].try_into().unwrap());
            assert_eq!(icon["sizes"], format!("{width}x{height}"), "{src} size");
            assert!(icon_body.len() >= 1000, "{src} non-trivial PNG");
        } else if expected_type == "image/svg+xml" {
            let svg = text(&icon_body);
            assert!(svg.starts_with("<svg "), "{src} SVG root");
            assert!(svg.contains("viewBox=\"0 0 512 512\""), "{src} viewBox");
            assert!(!svg.contains("script"), "{src} inert SVG");
            assert!(
                !svg.replace("http://www.w3.org/2000/svg", "")
                    .contains("http://"),
                "{src} remote SVG reference"
            );
            assert_eq!(icon["sizes"], "any");
        } else {
            panic!("unexpected manifest icon type for {src}: {expected_type}");
        }
        sizes.push(icon["sizes"].as_str().unwrap().to_owned());
        purposes.push(icon["purpose"].as_str().unwrap().to_owned());
    }
    assert!(sizes.contains(&"192x192".to_owned()));
    assert!(sizes.contains(&"512x512".to_owned()));
    assert!(purposes.contains(&"maskable".to_owned()));
    assert!(purposes.contains(&"any".to_owned()));

    let (notice_headers, notice_body) = get(addr, "/icons/NOTICE.txt");
    assert_eq!(status(&notice_headers), 200);
    assert!(notice_headers.contains("text/plain"));
    let notice = text(&notice_body);
    assert!(notice.contains("original"));
    assert!(notice.contains("MIT License"));
    assert!(notice.contains("No third-party"));
    for missing in [
        "/icons/missing.png",
        "/icons/../app.js",
        "/icons/",
        "/manifest.webmanifest/extra",
    ] {
        let (missing_headers, _) = get(addr, missing);
        assert_eq!(status(&missing_headers), 404, "{missing}");
    }
    let foreign = request(addr, "GET", "/manifest.webmanifest", "Host: localhost\r\n");
    let (foreign_headers, _) = split(&foreign);
    assert_eq!(status(foreign_headers), 403);
}

#[test]
fn service_worker_and_asset_version_are_versioned_no_store_and_host_checked() {
    let (server, _) = web_server();
    let addr = server.local_addr();
    let (worker_headers, worker_body) = get(addr, "/sw.js");
    assert_eq!(status(&worker_headers), 200);
    assert!(worker_headers.contains("text/javascript; charset=utf-8"));
    assert!(worker_headers.contains("no-store"));
    assert!(worker_headers.contains("nosniff"));
    assert!(worker_headers.contains("service-worker-allowed: /"));
    assert!(worker_headers.contains("referrer-policy: no-referrer"));
    assert!(worker_headers.contains("cross-origin-resource-policy: same-origin"));
    assert!(worker_headers.contains("default-src 'none'"));
    assert!(worker_headers.contains("script-src 'self'"));
    assert!(worker_headers.contains("worker-src 'self'"));
    assert!(worker_headers.contains("frame-ancestors 'none'"));
    assert!(!worker_headers.contains("unsafe-inline"));
    assert!(!worker_headers.contains("unsafe-eval"));
    let worker = text(&worker_body);
    let prefix = "self.__EXP_ASSET_VERSION__ = \"";
    assert!(
        worker.starts_with(prefix),
        "worker starts with version binding"
    );
    let rest = &worker[prefix.len()..];
    let (version, _) = rest.split_once('"').unwrap();
    assert_eq!(version.len(), 64);
    assert!(
        version
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    );
    for expected in [
        "importScripts(\"/pwa-policy.js\")",
        "caches",
        "createServiceWorker",
        "SKIP_WAITING",
        "GET_VERSION",
    ] {
        assert!(worker.contains(expected), "worker missing {expected}");
    }
    for forbidden in [
        "http://",
        "https://",
        "innerHTML",
        "localStorage",
        "sessionStorage",
        "indexedDB",
        "Authorization",
        "Bearer ",
        "eval(",
        "new Function",
    ] {
        assert!(!worker.contains(forbidden), "worker contains {forbidden}");
    }
    assert!(
        !worker.contains("/api"),
        "worker policy lives in pwa-policy.js"
    );

    let (version_headers, version_body) = get(addr, "/asset-version.json");
    assert_eq!(status(&version_headers), 200);
    assert!(version_headers.contains("application/json"));
    assert!(version_headers.contains("no-store"));
    assert!(version_headers.contains("nosniff"));
    assert!(version_headers.contains("default-src 'none'"));
    assert!(version_headers.contains("frame-ancestors 'none'"));
    let payload: serde_json::Value = serde_json::from_slice(&version_body).unwrap();
    assert_eq!(payload["version"], version);
    assert_eq!(
        text(&version_body),
        format!("{{\"version\":\"{version}\"}}")
    );
    assert!(!text(&version_body).contains("http"));

    let (again_headers, again_body) = get(addr, "/sw.js");
    assert_eq!(status(&again_headers), 200);
    assert_eq!(
        again_body, worker_body,
        "worker bytes are stable for the same assets"
    );
    assert_eq!(text(&version_body).len(), 78);

    for path in ["/sw.js", "/asset-version.json"] {
        let foreign = request(addr, "GET", path, "Host: localhost\r\n");
        let (headers, _) = split(&foreign);
        assert_eq!(status(headers), 403, "{path} host check");
        let post = request(
            addr,
            "POST",
            path,
            &format!("Host: {addr}\r\nContent-Length: 0\r\n"),
        );
        let (headers, _) = split(&post);
        assert_eq!(status(headers), 404, "{path} POST");
    }
    for path in [
        "/asset-version.json/extra",
        "/sw.js/extra",
        "/sw.js/",
        "/icons",
    ] {
        let (headers, _) = get(addr, path);
        assert_eq!(status(&headers), 404, "{path}");
    }
}

#[test]
fn pwa_policy_and_controller_assets_are_served_with_strict_csp_no_remote_or_unsafe_dom() {
    let (server, _) = web_server();
    let addr = server.local_addr();
    for (path, expected) in [
        (
            "/pwa-policy.js",
            &[
                "STATIC_ASSETS",
                "/manifest.webmanifest",
                "/icons/icon-maskable-512.png",
                "/asset-version.json",
                "classifyRequest",
                "exponential-shell-",
            ][..],
        ),
        (
            "/pwa.js",
            &[
                "createPwaController",
                "/asset-version.json",
                "SERVICE_UNAVAILABLE_MESSAGE",
                "UPDATE_MESSAGE",
                "Local service unavailable",
                "New shell version available",
                "serviceWorker",
                "updateViaCache",
                "GET_VERSION",
                "SKIP_WAITING",
                "no-store",
            ][..],
        ),
    ] {
        let (headers, body) = get(addr, path);
        assert_eq!(status(&headers), 200, "{path}");
        assert!(
            headers.contains("text/javascript; charset=utf-8"),
            "{path} type"
        );
        assert!(headers.contains("no-store"), "{path} no-store");
        assert!(headers.contains("nosniff"), "{path} nosniff");
        assert!(headers.contains("referrer-policy: no-referrer"), "{path}");
        assert!(
            headers.contains("cross-origin-resource-policy: same-origin"),
            "{path}"
        );
        assert!(headers.contains("default-src 'none'"), "{path} CSP");
        assert!(headers.contains("worker-src 'self'"), "{path} CSP");
        assert!(!headers.contains("unsafe-inline"), "{path} CSP");
        let source = text(&body);
        for needle in expected {
            assert!(source.contains(needle), "{path} missing {needle}");
        }
        for forbidden in [
            "http://",
            "https://",
            "innerHTML",
            "outerHTML",
            "insertAdjacentHTML",
            "document.write",
            "eval(",
            "new Function",
            "localStorage",
            "sessionStorage",
            "indexedDB",
            "Authorization",
            "Bearer ",
        ] {
            assert!(!source.contains(forbidden), "{path} contains {forbidden}");
        }
    }
    let (policy_headers, policy_body) = get(addr, "/pwa-policy.js");
    assert_eq!(status(&policy_headers), 200);
    let policy = text(&policy_body);
    assert!(
        policy.contains("\"/api\""),
        "policy explicitly excludes API"
    );
    assert!(policy.contains("\"/api/"));
    let (controller_headers, controller_body) = get(addr, "/pwa.js");
    assert_eq!(status(&controller_headers), 200);
    let controller = text(&controller_body);
    assert!(!controller.contains("/api"));
    assert!(!controller.to_ascii_lowercase().contains("token"));
    assert!(!controller.contains("caches."));
}
