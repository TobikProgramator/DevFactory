"""Headless browser probe executed inside the sandbox.

Usage: browser_check.py <url> <screenshot_path> [wait_ms]
Prints one JSON document describing what the page actually did.
"""
import json
import sys

from playwright.sync_api import sync_playwright


def main() -> int:
    url = sys.argv[1]
    shot = sys.argv[2]
    wait_ms = int(sys.argv[3]) if len(sys.argv) > 3 else 1500
    out: dict = {"url": url, "console": [], "page_errors": [], "failed_requests": []}
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.on("console", lambda m: out["console"].append({"type": m.type, "text": m.text[:500]}))
        page.on("pageerror", lambda e: out["page_errors"].append(str(e)[:1000]))
        page.on(
            "requestfailed",
            lambda r: out["failed_requests"].append({"url": r.url[:300], "failure": r.failure or ""}),
        )
        try:
            resp = page.goto(url, wait_until="networkidle", timeout=30000)
            out["status"] = resp.status if resp else None
        except Exception as exc:  # navigation failure is a result, not a crash
            out["navigation_error"] = str(exc)[:1000]
        page.wait_for_timeout(wait_ms)
        try:
            out["title"] = page.title()
            out["text_excerpt"] = (page.inner_text("body") or "")[:2000]
            page.screenshot(path=shot, full_page=True)
            out["screenshot"] = shot
        except Exception as exc:
            out["capture_error"] = str(exc)[:500]
        browser.close()
    out["console"] = out["console"][-50:]
    out["console_errors"] = [c for c in out["console"] if c["type"] == "error"]
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
