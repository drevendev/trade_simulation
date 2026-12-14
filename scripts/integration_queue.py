"""Reconcile PR gates on master without checking out or executing candidate code."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
from pathlib import Path

import head_evidence
import pr_target
import record_pull_request
import update_branches
import schemes

JOBS = {"build-and-test", "typescript", "policy-guard"}
VERDICT = re.compile(r"^## Verdict: (ACCEPT|REQUEST_CHANGES)[ \t]*\r?\n")
HEAD = re.compile(r"^(?:\*\*)?Head(?:\*\*)?\s*:?\s*`?([0-9a-f]{40})\b", re.I)
TARGET = "master"


def accepted(comments, reviewer, sha):
    """Only the current unedited QA decision counts. A later block cancels it."""
    for entry in reversed(comments):
        if (entry.get("user") or {}).get("login") != reviewer:
            continue
        text = entry["body"].strip()
        decision = VERDICT.match(text)
        if decision:
            head = HEAD.match(text[decision.end():].lstrip())
            return (decision[1] == "ACCEPT" and head is not None and head[1] == sha
                    and entry["created_at"] == entry["updated_at"])
        if text.startswith(("## SLOPSTER QA:", "## Verdict")):
            return False
    return False


def eligible(pr, repo, base, reviewer):
    n = pr["number"]
    return (pr["state"] == "open" and pr["draft"] is False
            and pr["head"]["repo"] is not None
            and pr["head"]["repo"]["full_name"] == repo == pr["base"]["repo"]["full_name"]
            and pr["base"]["ref"] == TARGET and pr["base"]["sha"] == base
            and pr["head"]["ref"].startswith(("zen/", "claude/"))
            and pr["user"]["login"] != reviewer and not pr.get("auto_merge")
            and n != 1348 and not re.search(r"\bdo not merge\b", pr["title"], re.I))


def safe_paths(files, total):
    """Automation and the mirror require explicit operator integration."""
    if not 0 < total == len(files):
        return False
    for file in files:
        for key in ("filename", "previous_filename"):
            if key == "previous_filename" and key not in file:
                continue
            path = file[key]
            if path in {"package.json", "package-lock.json"}:
                continue
            if (not path.startswith(("src/", "docs/"))
                    or path.startswith(("docs/zendev/", "docs/spec/mirror/"))
                    or path.endswith("AGENTS.md")):
                return False
    return True


def matches_pr(run, sha, number, base):
    return (run["path"] == ".github/workflows/ci.yml" and run["event"] == "pull_request"
            and run["head_sha"] == sha
            and any(p["number"] == number and p["head"]["sha"] == sha
                    and p["base"]["sha"] == base for p in run["pull_requests"]))


def trusted_status(status):
    creator = (status or {}).get("creator") or {}
    return creator.get("login") == "github-actions[bot]" and creator.get("id") == 41898282


def report(message):
    print(message)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a", encoding="utf-8") as out:
            print(f"- {message}", file=out)


def batch(items, now, limit=3):
    """Rotate a bounded batch so a persistent failure cannot starve the tail."""
    if len(items) <= limit:
        return items
    start = int(now.timestamp() // 900) * limit % len(items)
    return (items[start:] + items[:start])[:limit]


def green(checks, statuses, run, sha, number, base, previous=()):
    """Require the latest native CI suite without combining jobs across runs."""
    if not matches_pr(run, sha, number, base) or run["conclusion"] != "success":
        return False
    # Editing a PR body starts a new suite on the same SHA. Ignore only
    # completed, superseded runs of this same workflow on this PR and base.
    older = set()
    for old in previous:
        if (not matches_pr(old, sha, number, base) or old["status"] != "completed"
                or old["run_number"] >= run["run_number"]
                or old["run_started_at"] > run["run_started_at"]
                or old["check_suite_id"] == run["check_suite_id"]):
            return False
        older.add(old["check_suite_id"])
    required = [c for c in checks if c["name"] in JOBS
                and c["check_suite"]["id"] not in older]
    if (len(required) != len(JOBS) or {c["name"] for c in required} != JOBS
            or any(c["app"]["id"] != 15368 or c["head_sha"] != sha
                   or c["conclusion"] != "success" or c["status"] != "completed"
                   or c["check_suite"]["id"] != run["check_suite_id"] for c in required)):
        return False
    status = next((s for s in statuses if s["context"] == "mergeability"), None)
    return trusted_status(status) and status["state"] == "success"


def gh(*args, credential=None):
    env = os.environ.copy()
    for key in ("INTEGRATOR_TOKEN", "LEDGER_READ_TOKEN"):
        env.pop(key, None)
    if credential:
        env["GH_TOKEN"] = os.environ[credential]
    result = subprocess.run(["gh", "api", *args], env=env, check=True, timeout=60,
                            capture_output=True, encoding="utf-8")
    return json.loads(result.stdout) if result.stdout.strip() else None


class Queue:
    def __init__(self, repo):
        self.repo = repo
        self.root = "repos/" + repo
        active = schemes.active(schemes.load())
        if (active["id"] != "scheme/10" or active["verdict_owner"] != "andy-zen-dev"
                or set(active["required_checks"]) != JOBS | {"mergeability"}
                or any(role["model"] is not None for role in active["roles"].values())):
            raise ValueError("unrecognized integration scheme")
        self.observed_comments = {}
        self.reviewer = active["verdict_owner"]

    def get(self, path):
        return gh(f"{self.root}/{path}")

    def pages(self, path):
        pages = gh(f"{self.root}/{path}", "--paginate", "--slurp")
        return [row for page in pages for row in page]

    def base(self):
        return self.get("git/ref/heads/master")["object"]["sha"]

    def clear_reviews(self, n):
        query = """query($owner:String!, $name:String!, $n:Int!) {
          repository(owner:$owner, name:$name) { pullRequest(number:$n) {
            closingIssuesReferences(first:2) { totalCount nodes { repository { nameWithOwner } } }
            reviewDecision reviewThreads(first:100) {
              pageInfo { hasNextPage } nodes { isResolved }
            }
          } }
        }"""
        owner, name = self.repo.split("/")
        response = gh("graphql", "-f", "query=" + query, "-f", "owner=" + owner,
                      "-f", "name=" + name, "-F", f"n={n}")
        pr = response["data"]["repository"]["pullRequest"]
        threads = pr["reviewThreads"]
        # GitHub can interpret even a negated closing keyword as an extra closure.
        links = pr["closingIssuesReferences"]
        return (not response.get("errors") and pr["reviewDecision"] in (None, "APPROVED")
                and links["totalCount"] == 1 and len(links["nodes"]) == 1
                and links["nodes"][0]["repository"]["nameWithOwner"] == self.repo
                and not threads["pageInfo"]["hasNextPage"]
                and all(t["isResolved"] for t in threads["nodes"])
                and not any(r["state"] == "CHANGES_REQUESTED"
                            for r in self.pages(f"pulls/{n}/reviews?per_page=100")))

    def verify(self, number, sha, base):
        pr = self.get(f"pulls/{number}")
        if (not eligible(pr, self.repo, base, self.reviewer) or pr["head"]["sha"] != sha
                or pr["mergeable_state"] != "clean" or pr["mergeable"] is not True):
            return False
        if not safe_paths(self.pages(f"pulls/{number}/files?per_page=100"), pr["changed_files"]):
            return False
        if not self.clear_reviews(number):
            return False
        if self.get(f"compare/{base}...{sha}?per_page=1")["status"] != "ahead":
            return False
        checks = self.get(f"commits/{sha}/check-runs?per_page=100")
        statuses = self.get(f"commits/{sha}/statuses?per_page=100")
        runs = self.get(f"actions/workflows/ci.yml/runs?event=pull_request&head_sha={sha}&per_page=100")
        history = sorted(runs["workflow_runs"], key=lambda r: r["run_number"], reverse=True)
        if (checks["total_count"] != len(checks["check_runs"]) or not history
                or runs["total_count"] != len(history)
                or not green(checks["check_runs"], statuses, history[0],
                             sha, number, base, history[1:])):
            return False
        if not self.accepted(number, sha):
            return False
        return (self.get("git/ref/heads/" + pr["head"]["ref"])["object"]["sha"] == sha
                and self.base() == base)

    def accepted(self, number, sha):
        comments = self.pages(f"issues/{number}/comments?per_page=100")
        return accepted(comments, self.reviewer, sha)

    def master_passed(self, base):
        runs = self.get(f"actions/workflows/ci.yml/runs?event=push&head_sha={base}&per_page=1")
        return bool(runs["workflow_runs"] and runs["workflow_runs"][0]["conclusion"] == "success"
                    and runs["workflow_runs"][0]["head_branch"] == TARGET)

    def dispatch(self, workflow, **inputs):
        print(f"Dispatch {workflow} {inputs}")
        args = ["-f", "ref=master"]
        for key, value in inputs.items():
            args.extend(["-f", f"inputs[{key}]={value}"])
        gh(f"{self.root}/actions/workflows/{workflow}.yml/dispatches", *args)

    def sweep_busy(self, now):
        runs = self.get("actions/workflows/mergeability.yml/runs?branch=master&per_page=100")
        for run in runs["workflow_runs"]:
            if run["status"] == "completed" or run.get("event") == "workflow_run":
                continue
            started = record_pull_request.parse_time(run.get("run_started_at") or run.get("created_at"))
            if started and now - started > dt.timedelta(minutes=25):
                report("Stalled Mergeability sweep. Queueing a serialized retry.")
                continue
            return True
        return False

    def measure(self, pulls, repair, base_time=None):
        missing, unknown, red, evidence = [], [], [], []
        now = dt.datetime.now(dt.timezone.utc)
        for pr in pulls:
            n, sha = pr["number"], pr["head"]["sha"]
            statuses = self.get(f"commits/{sha}/statuses?per_page=100")
            status = next((s for s in statuses if s["context"] == "mergeability"), None)
            if not trusted_status(status) or status["state"] == "error":
                missing.append(n)
            elif status["state"] == "pending":
                if self.get(f"pulls/{n}")["mergeable"] is None:
                    unknown.append(n)
                else:
                    missing.append(n)
            elif status["state"] == "failure":
                # A failed update can leave a perfectly mergeable branch behind.
                current = self.get(f"pulls/{n}")
                if current["mergeable"] is True:
                    distance = self.get(f"compare/{pr['base']['sha']}...{sha}?per_page=1")["behind_by"]
                    if distance == 0 or update_branches.should_update(current, distance)[0]:
                        missing.append(n)
                        continue
                red.append(n)
            elif status["state"] != "success" or (base_time and status["created_at"] < base_time):
                missing.append(n)
            elif head_evidence.reportable(pr, sha)[0]:
                # CI can finish before the status arrives. Never treat a dispatch as proof.
                comments = self.pages(f"issues/{n}/comments?per_page=100")
                self.observed_comments[n] = comments
                if not head_evidence.already_said(comments, sha):
                    checks = self.get(f"commits/{sha}/check-runs?per_page=100")["check_runs"]
                    if head_evidence.green(checks, statuses)[0]:
                        evidence.append(sha)
        report(f"Open PRs {len(pulls)}, missing or stale {missing}, computing {unknown}, "
               f"red {red}, missing head evidence {len(evidence)}")
        if repair:
            if missing and not self.sweep_busy(now):
                self.dispatch("mergeability")
            for sha in batch(evidence, now):
                self.dispatch("head-evidence", sha=sha)
        return not missing and not unknown

    def edits(self, pulls, repair, now):
        pending, refused = [], []
        for pr in pulls:
            if not pr_target.local_zen(pr, self.repo):
                continue
            state = pr_target.edit_state(pr, self.pages)
            if state == "pending":
                pending.append((pr["number"], pr["head"]["sha"]))
            elif state == "refused":
                refused.append(pr["number"])
        report(f"Pending zen edits {[n for n, _ in pending]}, refused on current head {refused}")
        if repair:
            for n, sha in batch(pending, now):
                self.dispatch("zen-edit", number=n, sha=sha)

    def ledger(self, repair, now):
        """Check real record paths. The recorder can warn and still exit zero."""
        cutoff = now - dt.timedelta(days=7)
        recent = []
        for page in range(1, 11):
            closed = self.get(f"pulls?state=closed&sort=updated&direction=desc&per_page=100&page={page}")
            recent.extend(record_pull_request.closed_since(closed, cutoff.isoformat()))
            if len(closed) < 100 or record_pull_request.parse_time(closed[-1]["updated_at"]) < cutoff:
                break
        else:
            raise RuntimeError("closure scan truncated")
        if not recent:
            return True
        if os.environ.get("GITHUB_ACTIONS") and os.environ.get("LEDGER_READ_TOKEN") == "":
            raise RuntimeError("closure index credential unavailable")
        owner = self.repo.split("/")[0]
        tree = gh(f"repos/{owner}/zen-telemetry/git/trees/HEAD?recursive=1",
                  credential="LEDGER_READ_TOKEN" if os.environ.get("LEDGER_READ_TOKEN") else None)
        if tree["truncated"]:
            raise RuntimeError("telemetry index truncated")
        recorded = {e["path"] for e in tree["tree"] if e["type"] == "blob"}
        missing = sorted(pr["number"] for pr in recent
                         if record_pull_request.record_path(pr) not in recorded)
        report(f"Missing closure records {missing}")
        if repair and missing:
            for n in batch(missing, now):
                self.dispatch("pr-ledger", number=n)
        return not missing

    def reconcile(self, base, repair):
        pulls = self.pages("pulls?state=open&base=master&sort=created&direction=asc&per_page=100")
        now = dt.datetime.now(dt.timezone.utc)
        base_time = self.get(f"git/commits/{base}")["committer"]["date"]
        # A partial outage must not suppress unrelated repairs, or allow integration.
        self.observed_comments.clear()
        failures = []
        complete = True
        for name, operation, args in (
            ("measurement", self.measure, (pulls, repair, base_time)),
            ("edits", self.edits, (pulls, repair, now)),
            ("ledger", self.ledger, (repair, now)),
        ):
            try:
                if operation(*args) is False:
                    complete = False
            except (subprocess.SubprocessError, RuntimeError, ValueError, KeyError) as error:
                failures.append(name)
                report(f"{name} unavailable ({type(error).__name__}). Retry on next pass.")
        if failures:
            raise RuntimeError("incomplete queue scan: " + ", ".join(failures))
        return pulls, complete

    def candidate(self, base, repair=False):
        pulls, complete = self.reconcile(base, repair)
        if not complete or not self.master_passed(base):
            report("Waiting for status, ledger or master CI")
            return None
        for pr in pulls:
            n, sha = pr["number"], pr["head"]["sha"]
            # Reuse the initial scan only to shortlist. verify() always fetches fresh comments.
            if (eligible(pr, self.repo, base, self.reviewer)
                    and accepted(self.observed_comments.get(n, []), self.reviewer, sha)):
                if self.verify(n, sha, base):
                    return n, sha
                print(f"#{n} verdict found but integration gates are incomplete")
        return None

    def integrate(self, n, sha, base):
        # The second pass is a fresh process, with a separately scoped App token.
        if not self.master_passed(base) or not self.verify(n, sha, base):
            raise RuntimeError("candidate no longer eligible")
        result = gh(f"{self.root}/pulls/{n}/merge", "-X", "PUT",
                    "-f", f"sha={sha}", "-f", "merge_method=merge",
                    credential="INTEGRATOR_TOKEN")
        if result["merged"] is not True:
            raise RuntimeError("merge refused")
        print(f"Merged #{n} at {result['sha']}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"))
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--repair", action="store_true")
    modes.add_argument("--closures", action="store_true", help="master push, repair ledger only")
    modes.add_argument("--catch-up", action="store_true", help="repair after master CI without integrating")
    modes.add_argument("--merge", type=int)
    args = parser.parse_args()
    queue = Queue(args.repo)
    base = queue.base()
    if args.closures or args.catch_up or args.repair or args.merge is not None:
        allowed = {"push"} if args.closures else {"workflow_run", "workflow_dispatch"}
        if args.catch_up:
            allowed = {"workflow_run"}
        if (os.environ.get("GITHUB_REF") != "refs/heads/master"
                or os.environ.get("GITHUB_SHA") != base
                or os.environ.get("GITHUB_REPOSITORY") != args.repo
                or os.environ.get("GITHUB_EVENT_NAME") not in allowed):
            raise RuntimeError("unexpected event or stale master")
        if os.environ["GITHUB_EVENT_NAME"] == "workflow_run":
            source = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))["workflow_run"]
            if args.catch_up:
                if (source["event"] != "push" or source["head_branch"] != TARGET
                        or source["path"] != ".github/workflows/ci.yml" or source["head_sha"] != base):
                    raise RuntimeError("expected push CI on the current master")
                queue.reconcile(base, True)
                return
            if (source["event"] != "schedule" or source["head_branch"] != TARGET
                    or source["path"] != ".github/workflows/zendev-watchdog.yml"
                    or source["conclusion"] != "success"):
                raise RuntimeError("unexpected upstream run")
    if args.closures:
        queue.ledger(True, dt.datetime.now(dt.timezone.utc))
        return
    if args.merge is not None:
        if os.environ.get("GITHUB_EVENT_NAME") != "workflow_run":
            raise RuntimeError("manual dispatch cannot merge")
        queue.integrate(args.merge, os.environ["CANDIDATE_SHA"], base)
        return
    candidate = queue.candidate(base, args.repair)
    print("Eligible PR", candidate)
    if (candidate and args.repair and os.environ.get("GITHUB_EVENT_NAME") == "workflow_run"
            and os.environ.get("GITHUB_OUTPUT")):
        number, sha = candidate
        if not re.fullmatch("[0-9a-f]{40}", sha) or type(number) is not int:
            raise RuntimeError("invalid candidate")
        with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as out:
            print(f"number={number}\nsha={sha}", file=out)


if __name__ == "__main__":
    main()
