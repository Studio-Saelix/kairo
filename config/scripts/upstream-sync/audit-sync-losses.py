#!/usr/bin/env python3
"""Mechanical loss audit for a Kairo upstream sync.

Answers three questions without reading thousands of commits:

1. For every path upstream changed between the merge base and the upstream tag,
   what did the merged tree end up with (upstream content, fork content, merge
   of both, or nothing)? Anything absent, equal to the fork side, or equal to
   the base is a candidate loss.
2. Of the files the merge resolved by hand (git show --remerge-diff), which
   upstream lines were dropped, and which lines were substituted?
3. Which upstream additions (tests, docs, workflows, skills) never arrived?

Usage (rerunnable on the next sync, against any checkout of the repository):

    python3 config/scripts/upstream-sync/audit-sync-losses.py \
      --repo /path/to/kairo \
      --base <merge-base> \
      --upstream <upstream-tag> \
      --fork <merge-commit>^1 \
      --merge <merge-commit> \
      --current origin/main \
      --out out/

Read out/summary.txt first, then out/renamed-counterparts.tsv and
out/upstream-additions-missing.tsv for hard losses, then
out/remerge-hunks.tsv for hand resolutions that dropped upstream lines.
Writes TSVs into --out. Read-only; never touches the worktree.

Run it on a trusted checkout: `git show --remerge-diff` can invoke a merge
driver configured by the repository, so this tool does not sandbox drivers.
"""

import argparse
import os
import re
import subprocess
import sys

GIT = ["git"]

# Never let a caller or a repository config run an external diff or textconv on
# caller-supplied input. The remerge still runs a configured merge driver, so the
# script expects a trusted checkout (see the module docstring).
GIT_ENV = dict(os.environ)
GIT_ENV.pop("GIT_EXTERNAL_DIFF", None)
GIT_ENV["GIT_PAGER"] = "cat"


def git(*args, check=True):
    p = subprocess.run(GIT + list(args), stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, env=GIT_ENV)
    if check and p.returncode != 0:
        raise SystemExit(
            "git %s failed: %s" % (" ".join(args),
                                   p.stderr.decode("utf-8", "replace")[:400]))
    return p.stdout.decode("utf-8", "replace")


def resolve_revision(rev):
    """A caller-supplied revision as an immutable commit id."""
    return git("rev-parse", "--verify", "--end-of-options",
               "%s^{commit}" % rev).strip()


def blob(rev, path):
    """Return the text of rev:path, or None when absent."""
    p = subprocess.run(GIT + ["cat-file", "-e", "%s:%s" % (rev, path)],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if p.returncode != 0:
        return None
    return git("cat-file", "blob", "%s:%s" % (rev, path))


def changed_paths(a, b):
    out = git("diff", "--no-ext-diff", "--no-textconv", "--no-renames",
              "--name-only", "-z", a, b)
    return [p for p in out.split("\0") if p]


def numstat(a, b):
    """path -> (added, deleted) for a..b."""
    res = {}
    for line in git("diff", "--no-ext-diff", "--no-textconv", "--no-renames",
                    "--numstat", a, b).splitlines():
        parts = line.split("\t")
        if len(parts) != 3:
            continue
        add, dele, path = parts
        res[path] = (add, dele)
    return res


def hunk_blocks(patch):
    """Split a file patch into (header, body) pairs."""
    blocks = []
    cur = []
    for line in patch.splitlines():
        if line.startswith("@@"):
            if cur:
                blocks.append(cur)
            cur = [line]
        elif cur:
            cur.append(line)
    if cur:
        blocks.append(cur)
    return blocks


RE_FILE = re.compile(r"^diff --git a/(.*) b/(.*)$")
RE_HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$")


def parse_remerge(patch_text):
    """Yield dicts: path, status, conflict, blocks (list of hunk dicts)."""
    files = []
    cur = None
    for line in patch_text.splitlines():
        m = RE_FILE.match(line)
        if m:
            cur = {"path": m.group(2), "status": "modified",
                   "conflict": "", "headers": [], "hunks": []}
            files.append(cur)
            continue
        if cur is None:
            continue
        if line.startswith("deleted file mode"):
            cur["status"] = "deleted"
        elif line.startswith("new file mode"):
            cur["status"] = "new"
        elif line.startswith("remerge CONFLICT"):
            cur["conflict"] = line
        elif line.startswith("@@"):
            m = RE_HUNK.match(line)
            cur["hunks"].append({"header": line, "minus": [], "plus": [],
                                 "old": int(m.group(1)) if m else 0,
                                 "new": int(m.group(3)) if m else 0})
        elif cur["hunks"]:
            h = cur["hunks"][-1]
            if line.startswith("-"):
                h["minus"].append(line[1:])
            elif line.startswith("+"):
                h["plus"].append(line[1:])
    return files


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=".")
    ap.add_argument("--base", required=True)
    ap.add_argument("--upstream", required=True)
    ap.add_argument("--fork", required=True)
    ap.add_argument("--merge", required=True)
    ap.add_argument("--current", default="origin/main")
    ap.add_argument("--out", default="out")
    args = ap.parse_args()

    global GIT
    GIT = ["git", "-C", args.repo]
    os.makedirs(args.out, exist_ok=True)

    # Resolve every caller-supplied revision to a commit id up front, so a
    # value such as --output=/tmp/x can never be parsed by Git as an option.
    for name in ("base", "upstream", "fork", "merge", "current"):
        setattr(args, name, resolve_revision(getattr(args, name)))

    # ---------------------------------------------------------------- 1
    up_changed = changed_paths(args.base, args.upstream)
    up_stat = numstat(args.base, args.upstream)

    rows = []
    for p in up_changed:
        b = blob(args.base, p)
        f = blob(args.fork, p)
        u = blob(args.upstream, p)
        m = blob(args.merge, p)
        c = blob(args.current, p)
        if m is None:
            verdict = "absent_in_merge"
        elif f is None:
            verdict = "adopted"          # fork had deleted it; merge kept it
        elif m == u and m == f:
            verdict = "identical_all_sides"
        elif m == u:
            verdict = "adopted"
        elif m == b and u != b:
            verdict = "reverted_to_base"
        elif m == f:
            verdict = "fork_side_kept"
        else:
            verdict = "merge_mix"
        if c is None:
            still = "absent_in_current"
        elif c == m:
            still = "unchanged_since_merge"
        elif c == u:
            still = "current_matches_upstream"
        else:
            still = "current_differs"
        a, d = up_stat.get(p, ("0", "0"))
        rows.append([p, verdict, still, a, d,
                     "y" if b is not None else "n",
                     "y" if f is not None else "n",
                     "y" if u is not None else "n",
                     "y" if m is not None else "n",
                     "y" if c is not None else "n"])

    with open(os.path.join(args.out, "upstream-files.tsv"), "w") as fh:
        fh.write("path\tverdict\tcurrent\tup_added\tup_deleted\tin_base"
                 "\tin_fork\tin_upstream\tin_merge\tin_current\n")
        for r in rows:
            fh.write("\t".join(r) + "\n")

    # ---------------------------------------------------------------- 2
    remerge = git("show", "--no-ext-diff", "--no-textconv", "--remerge-diff",
                  args.merge, "--format=")
    files = parse_remerge(remerge)
    # line provenance needs the raw file contents
    cache = {}

    def lines_of(rev, path):
        key = (rev, path)
        if key not in cache:
            t = blob(rev, path)
            cache[key] = set(t.splitlines()) if t else set()
        return cache[key]

    with open(os.path.join(args.out, "remerge-hunks.tsv"), "w") as fh:
        fh.write("path\tstatus\thunk\tupstream_lines_dropped"
                 "\tfork_lines_dropped\tmerge_lines_added\tsample_dropped\n")
        for f in files:
            p = f["path"]
            u_lines = lines_of(args.upstream, p)
            f_lines = lines_of(args.fork, p)
            for i, h in enumerate(f["hunks"]):
                minus = [x for x in h["minus"] if x.strip()]
                plus = [x for x in h["plus"] if x.strip()]
                up_drop = [x for x in minus if x in u_lines and x not in f_lines]
                fork_drop = [x for x in minus if x in f_lines]
                sample = " | ".join(x.strip()[:90] for x in up_drop[:2])
                fh.write("%s\t%s\t%s\t%d\t%d\t%d\t%s\n" % (
                    p, f["status"], i, len(up_drop), len(fork_drop),
                    len(plus), sample.replace("\t", " ")))

    with open(os.path.join(args.out, "remerge-files.txt"), "w") as fh:
        for f in files:
            up_drop = 0
            for h in f["hunks"]:
                u_lines = lines_of(args.upstream, f["path"])
                f_lines = lines_of(args.fork, f["path"])
                up_drop += len([x for x in h["minus"]
                                if x.strip() and x in u_lines and x not in f_lines])
            fh.write("%s\t%s\t%d\n" % (f["path"], f["status"], up_drop))

    # ---------------------------------------------------------------- 3
    # Upstream additions that never arrived: deleted tests, docs, workflows,
    # skills. Listed as base-absent or upstream-new paths missing from merge.
    with open(os.path.join(args.out, "upstream-additions-missing.tsv"), "w") as fh:
        fh.write("path\tup_added\tin_fork\tin_merge\tin_current\n")
        for p in sorted(up_changed):
            a = up_stat.get(p, ("0", "0"))[0]
            if a in ("0", "-"):
                continue
            in_fork = blob(args.fork, p) is not None
            in_merge = blob(args.merge, p) is not None
            in_cur = blob(args.current, p) is not None
            if not in_merge:
                fh.write("%s\t%s\t%s\t%s\t%s\n" % (
                    p, a, "y" if in_fork else "n",
                    "y" if in_merge else "n", "y" if in_cur else "n"))

    # ---------------------------------------------------------------- 4
    # Upstream additions that are absent from the merged file. Blocks of
    # consecutive added lines are matched as contiguous runs, so brace-only
    # "matches" cannot fake presence. A single added line is its own block, so
    # a one-line guard dropped from a mixed merge still gets a content-loss row.
    # A file that was renamed or split will look bad here; sections 6 and 7
    # resolve those.
    def added_blocks_from_patch(patch):
        """Added lines inside hunks; file headers before the first hunk are not content."""
        blocks, cur, in_hunk = [], [], False
        for line in patch.splitlines():
            if line.startswith("@@"):
                in_hunk = True
                if cur:
                    blocks.append(cur)
                cur = []
                continue
            if not in_hunk:
                continue
            if line.startswith("+"):
                cur.append(line[1:].rstrip())
            else:
                if cur:
                    blocks.append(cur)
                cur = []
        if cur:
            blocks.append(cur)
        return blocks

    def added_blocks(a, b, path):
        patch = git("diff", "--no-ext-diff", "--no-textconv", "-U0", a, b, "--", path)
        return added_blocks_from_patch(patch)

    def contains_block(body_lines, block):
        if not block:
            return True
        first = block[0]
        n = len(block)
        for i in range(len(body_lines) - n + 1):
            if body_lines[i] == first:
                ok = True
                for j in range(1, n):
                    if body_lines[i + j] != block[j]:
                        ok = False
                        break
                if ok:
                    return True
        return False

    with open(os.path.join(args.out, "upstream-content-absent.tsv"), "w") as fh:
        fh.write("path\tup_added\tblocks\tblocks_missing\tmissing_sample\n")
        for p in sorted(up_changed):
            a, _ = up_stat.get(p, ("0", "0"))
            if a in ("0", "-"):
                continue
            m = blob(args.merge, p)
            if m is None:
                continue
            blocks = added_blocks(args.base, args.upstream, p)
            if not blocks:
                continue
            body = [line.rstrip() for line in m.splitlines()]
            missing = [b for b in blocks if not contains_block(body, b)]
            if missing:
                sample = " / ".join(x.strip()[:70] for x in missing[0][:2])
                fh.write("%s\t%s\t%d\t%d\t%s\n" % (
                    p, a, len(blocks), len(missing), sample.replace("\t", " ")))

    # ---------------------------------------------------------------- 5
    # Renamed or replaced paths: upstream kept editing the Orca-named file,
    # Kairo renamed it. Compare upstream's additions with the Kairo-named
    # counterpart so a relabelled file cannot hide a lost upstream change.
    # Kairo renames two ways: orca -> kairo anywhere in the path, and
    # skill-guides/<name> -> skill-guides/kairo-<name> where no "orca".
    def kairo_counterparts(path):
        out = []
        for old, new in (("orca", "kairo"), ("ORCA", "KAIRO"), ("Orca", "Kairo")):
            if old in path:
                out.append(path.replace(old, new))
        if path.startswith("skill-guides/"):
            rest = path[len("skill-guides/"):]
            top, _, tail = rest.partition("/")
            if "orca" not in top.lower():
                out.append("skill-guides/kairo-" + top + ("/" + tail if tail else ""))
        return out

    def doc_blocks(a, b, path):
        """Doc hunks are often one line, so docs keep every added line."""
        if path.endswith(".md"):
            patch = git("diff", "--no-ext-diff", "--no-textconv", "-U0", a, b, "--", path)
            return [[line] for block in added_blocks_from_patch(patch) for line in block]
        return added_blocks(a, b, path)

    with open(os.path.join(args.out, "renamed-counterparts.tsv"), "w") as fh:
        fh.write("upstream_path\tkairo_path\tup_added"
                 "\tblocks_missing\tmissing_sample\n")
        for p in sorted(up_changed):
            if blob(args.merge, p) is not None:
                continue
            blocks = doc_blocks(args.base, args.upstream, p)
            if not blocks:
                continue
            for cand in kairo_counterparts(p):
                m = blob(args.merge, cand)
                if m is None:
                    continue
                body = [line.rstrip() for line in m.splitlines()]
                # Kairo renames Orca in prose; accept an orca->kairo swap.
                missing = []
                for b in blocks:
                    if contains_block(body, b):
                        continue
                    swapped = [line.replace("Orca", "Kairo").replace("orca", "kairo")
                               for line in b]
                    if contains_block(body, swapped):
                        continue
                    missing.append(b)
                sample = ""
                if missing:
                    sample = " / ".join(x.strip()[:70] for x in missing[0][:2])
                fh.write("%s\t%s\t%d\t%d\t%s\n" % (
                    p, cand, len(blocks), len(missing), sample.replace("\t", " ")))
                break

    # ---------------------------------------------------------------- 6
    # Locale keys: upstream-added keys that the merged catalogs lack, split
    # into "upstream added this key in the window" (a new feature's copy) and
    # "key was already there" (upstream reworded it).
    def flatten(obj, prefix=""):
        out = {}
        if isinstance(obj, dict):
            for k, v in obj.items():
                out.update(flatten(v, prefix + "." + k if prefix else k))
        else:
            out[prefix] = obj
        return out

    import json
    catalogs = ["src/renderer/src/i18n/locales/en.json",
                "src/renderer/src/i18n/en-runtime-required.json",
                "mobile/src/i18n/locales/en.json"]
    with open(os.path.join(args.out, "locale-keys.tsv"), "w") as fh:
        fh.write("catalog\tkey\tstate\n")
        for cat in catalogs:
            def load(rev):
                t = blob(rev, cat)
                return flatten(json.loads(t)) if t else {}
            base_keys = load(args.base)
            up_keys = load(args.upstream)
            merge_keys = load(args.merge)
            cur_keys = load(args.current)
            for key in sorted(up_keys):
                if key in merge_keys:
                    continue
                if key not in base_keys:
                    state = "upstream_added_key_missing"
                elif key in cur_keys:
                    state = "missing_at_merge_present_now"
                else:
                    state = "upstream_key_missing"
                fh.write("%s\t%s\t%s\n" % (cat, key, state))

    # ---------------------------------------------------------------- 7
    with open(os.path.join(args.out, "summary.txt"), "w") as fh:
        counts = {}
        for r in rows:
            counts[r[1]] = counts.get(r[1], 0) + 1
        fh.write("upstream changed paths: %d\n" % len(rows))
        for k in sorted(counts, key=lambda k: -counts[k]):
            fh.write("  %-22s %d\n" % (k, counts[k]))
        fh.write("remerge-resolved files: %d\n" % len(files))
        absent = [r for r in rows if r[1] == "absent_in_merge"]
        fork_absent = [r for r in absent if r[6] == "n"]
        both_deleted = [r for r in fork_absent if r[7] == "n"]
        fh.write("absent in merge: %d\n" % len(absent))
        fh.write("  fork side absent: %d (upstream also changed: %d, both deleted: %d)\n" % (
            len(fork_absent), len(fork_absent) - len(both_deleted), len(both_deleted)))
        fh.write("  upstream deleted, fork side had it: %d\n" % (
            len([r for r in absent if r[6] == "y" and r[7] == "n"])))
    sys.stdout.write(open(os.path.join(args.out, "summary.txt")).read())


if __name__ == "__main__":
    main()
