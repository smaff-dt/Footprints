"""Checks shared by the browser tests.

Each check prints "ok" or "FAIL" with what it looked at; finish() ends the
test with an error when any check failed, so a problem cannot go unnoticed
in a page of output."""
import sys

_failed = []


def check(label, ok, detail=""):
    ok = bool(ok)
    if not ok:
        _failed.append(label)
    shown = "" if detail is None or detail == "" or detail == [] else f" — {detail}"
    print(f"{'ok  ' if ok else 'FAIL'} {label}{shown}")
    return ok


def allow_sites(ctx, *sites):
    """Marks sites as already allowed by the user, as after answering the extension's small window."""
    worker = ctx.service_workers[0]
    worker.evaluate("sites => chrome.storage.local.set({ 'allowed-sites': sites })", list(sites))


def finish():
    if _failed:
        print(f"\n{len(_failed)} check(s) failed:")
        for label in _failed:
            print(f"  - {label}")
        sys.exit(1)
    print("\nall checks passed")
