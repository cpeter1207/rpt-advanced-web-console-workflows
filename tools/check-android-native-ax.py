"""Verify the fixture's named controls in Chrome's Android UI Automator hierarchy."""

import argparse
from pathlib import Path
import re
import secrets
import subprocess
from xml.etree import ElementTree

CHROME = "com.android.chrome"
WEB_VIEW = "android.webkit.WebView"
CONTROLS = ("Freeze meters", "Read current levels")
BOUNDS = re.compile(r"\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]")


def capture(serial):
    if not re.fullmatch(r"emulator-\d+", serial):
        raise ValueError("Use the disposable Android emulator selected by run-android.sh")
    adb = ["adb", "-s", serial]
    remote = "/data/local/tmp/rpt-console-native-ax-" + secrets.token_hex(8) + ".xml"
    try:
        subprocess.run(
            [*adb, "shell", "uiautomator", "dump", remote],
            check=True, capture_output=True, timeout=20,
        )
        return subprocess.check_output([*adb, "exec-out", "cat", remote], timeout=5)
    finally:
        subprocess.run([*adb, "shell", "rm", "-f", remote], timeout=5, check=True)


def check(snapshot):
    root = ElementTree.fromstring(snapshot)
    if root.tag != "hierarchy":
        raise ValueError("Expected a UI Automator XML hierarchy")
    web_views = [node for node in root.iter("node")
                 if node.get("package") == CHROME and node.get("class") == WEB_VIEW]
    if not web_views:
        raise ValueError("Chrome's native web-content subtree was absent")
    labels = set()
    for web_view in web_views:
        for node in web_view.iter("node"):
            if (node.get("package") != CHROME or node.get("enabled") != "true"
                    or node.get("clickable") != "true"):
                continue
            rectangle = BOUNDS.fullmatch(node.get("bounds", ""))
            if rectangle:
                left, top, right, bottom = map(int, rectangle.groups())
                if left < right and top < bottom:
                    labels.update(node.get(field, "").strip() for field in ("text", "content-desc"))
    missing = [label for label in CONTROLS if label not in labels]
    if missing:
        raise ValueError("Missing actionable Chrome web-content controls: " + ", ".join(missing))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--serial")
    source.add_argument("--xml", type=Path)
    args = parser.parse_args()
    check(args.xml.read_bytes() if args.xml else capture(args.serial))
    print("Android native UI hierarchy exposed both actionable Diagnostics meter controls.")


if __name__ == "__main__":
    main()
