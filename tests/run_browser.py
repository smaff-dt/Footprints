"""Runs every browser test, one after the other (npm run test:browser).

These tests use a real Chromium with the real extension on small test pages:
taking snapshots by hand and automatically, the page map, and the whole app
with a stand-in for Dynatrace. Some tests leave files the next ones read (a
snapshot, its measurements), so the order matters.

Needs once:  pip install -r tests/requirements.txt  and  python3 -m playwright install chromium
Run one test only:  python3 tests/run_browser.py auto      (any part of its name)
"""
import os, pathlib, subprocess, sys, time

ROOT = pathlib.Path(__file__).resolve().parent.parent
ESBUILD = str(ROOT / "node_modules" / ".bin" / ("esbuild.cmd" if os.name == "nt" else "esbuild"))
OUT = ROOT / "tests" / "app"
PY = [sys.executable]

BUNDLE = ["--bundle", "--format=iife", "--jsx=automatic", "--loader:.woff2=dataurl", "--loader:.woff=dataurl", "--log-level=warning", '--define:process.env.NODE_ENV="production"']
MOCKS = ["--alias:@dynatrace-sdk/client-query=./tests/app/mock/query.ts", "--alias:@dynatrace-sdk/client-document=./tests/app/mock/document.ts",
         "--alias:@dynatrace-sdk/client-iam=./tests/app/mock/iam.ts"]
NODE = ["--bundle", "--platform=node", "--format=esm", "--log-level=warning"]


def node_test(name):
    """A TypeScript test run by Node: bundled first."""
    built = str(OUT / f"{name}.mjs")
    return [[ESBUILD, f"tests/app/{name}.ts", f"--outfile={built}", *NODE], ["node", built]]


# (name, what it shows, commands, extra environment)
TESTS = [
    ("overlay", "recorded elements are found on the page; the map of a snapshot is complete", [PY + ["tests/overlay/run.py"]], {}),
    ("by-hand", "a snapshot taken by hand travels from the page to the app", [PY + ["tests/overlay/e2e.py"]], {}),
    ("long-page", "a long page with a sticky header and a cookie bar is pictured cleanly", [PY + ["tests/overlay/capture_test.py"]], {}),
    ("frames", "the extension is reached from frames like the Dynatrace app's", [PY + ["tests/overlay/frame_test.py"]], {}),
    ("permission", "a site is opened only after the user allowed it, once per site", [PY + ["tests/overlay/approval_test.py"]], {}),
    ("auto", "automatic desktop and mobile snapshots, measured at other widths", [PY + ["tests/overlay/auto_test.py"]], {}),
    ("auto-wide", "a page wider than a phone is pictured whole", [PY + ["tests/overlay/auto_test.py"]], {"PAGE": "responsive-wide.html"}),
    ("heights", "a page that follows the window height is measured at several heights", [PY + ["tests/overlay/height_test.py"]], {}),
    ("place-widths", "clicks from other window widths land on the right element", node_test("place_test"), {}),
    ("place-heights", "clicks from other window heights land on the right element", node_test("height_place_test"), {}),
    ("page-map", "zones, heatmaps and table on a snapshot",
     [[ESBUILD, "tests/app/harness.tsx", f"--outfile={OUT / 'harness.js'}", *BUNDLE], PY + ["tests/app/snapshot_view_test.py"]], {}),
    ("app", "the whole app with a stand-in for Dynatrace",
     [[ESBUILD, "tests/app/app_harness.tsx", f"--outfile={OUT / 'app_harness.js'}", *BUNDLE, *MOCKS], PY + ["tests/app/app_test.py"]], {}),
]


def main():
    only = sys.argv[1:]
    chosen = [t for t in TESTS if not only or any(o in t[0] for o in only)]
    if not chosen:
        print("No test with that name. Tests:", ", ".join(t[0] for t in TESTS))
        return 2
    results = []
    for name, what, commands, env in chosen:
        print(f"\n━━ {name}: {what}", flush=True)
        start = time.time()
        ok = True
        for command in commands:
            try:
                done = subprocess.run(command, cwd=ROOT, env={**os.environ, **env}, timeout=420)
                ok = done.returncode == 0
            except subprocess.TimeoutExpired:
                print("FAIL the test did not finish in 7 minutes")
                ok = False
            if not ok:
                break
        results.append((name, ok, time.time() - start))
    print("\n━━ Summary")
    for name, ok, seconds in results:
        print(f"{'ok  ' if ok else 'FAIL'} {name:14} {seconds:5.0f} s")
    failed = [name for name, ok, _ in results if not ok]
    print(f"\n{len(failed)} of {len(results)} browser tests failed: {', '.join(failed)}" if failed else f"\nall {len(results)} browser tests passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
