"""Remove obsolete statuses from closed Issues and flag conflicts on open ones.

GitHub deletes a label by name. A concurrent writer can reapply that name
after our last read. A fresh event or a complete-looking timeline cannot
make the subsequent deletion safe (#791, SLP-802-02). Events and batch
repair therefore never choose a status to remove on an open Issue.

For a single open Issue, pause every writer and inspect the timeline first.
Use reconcile-open --dry-run, independently verify the latest application
among present statuses, then supply its numeric event ID with --apply
--writers-paused --expect-event ID. Keep writers paused until a fresh dry
run confirms a single status. An incomplete read or changed history stops
the procedure. The operator owns exclusivity, which the API cannot prove.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
from typing import NamedTuple, Optional

# Same directory: `python scripts/issue_status.py` puts it first on the path, and the
# tests put it there explicitly. The one definition of a status label (#121, #130), so
# that the closed rule and the open rule can never disagree about which labels are theirs.
from cleanup_closed_issues import is_status_label

CLOSED = "closed"
LABELED = "labeled"

DRY_RUN = "dry-run"
APPLY = "apply"

# GitHub asks an integration that makes many mutating requests to leave a second between
# them, and answers a burst with a secondary rate limit. The repair removes about ninety
# labels, once; an event run removes one or two and never waits.
PAUSE_SECONDS = 1.0


class LabelEvent(NamedTuple):
    """One application or removal, from the Issue's history."""

    name: str
    at: str  # `created_at`, ISO 8601 UTC as the API writes it, so it sorts as text
    id: int  # the event's id, which orders two applications within one second
    actor: str
    kind: str = LABELED


class Decision(NamedTuple):
    remove: list  # status labels to take off, in the order the Issue lists them
    keep: Optional[str]  # latest visible application, advisory only
    reason: str  # one line for the step summary
    review: bool = False


# ------------------------------------------------------------------------------ rules


def status_labels(names) -> list:
    """The names on the status axis, in the order given. Pure."""
    return [name for name in names if is_status_label(name)]


def last_applications(history) -> dict:
    """The latest application of each label name in a history. Pure."""
    latest = {}
    for event in history:
        if event.kind != LABELED:
            continue
        known = latest.get(event.name)
        if known is None or (event.at, event.id) > (known.at, known.id):
            latest[event.name] = event
    return latest


def applied_last(present, history) -> Optional[str]:
    """Latest visible application, only if membership and history agree.

    A removal followed by a missing reapplication must not give an old
    application priority. An entirely invisible remove/reapply pair still
    needs the operator's independently confirmed event ID.
    """
    visible = {}
    seen = set()
    for event in sorted(history, key=lambda e: (e.at, e.id)):
        if not is_status_label(event.name):
            continue
        if not event.at or event.id <= 0 or event.id in seen:
            return None
        seen.add(event.id)
        if event.kind == LABELED and event.name not in visible:
            visible[event.name] = event
        elif event.kind == "unlabeled" and event.name in visible:
            del visible[event.name]
        else:
            return None
    if not visible or set(present) != set(visible):
        return None
    return max(visible, key=lambda name: (visible[name].at, visible[name].id))


def decide(action, state, labels, applied=None, history=(), is_pull_request=False) -> Decision:
    """Which `status:*` labels come off one Issue after one event. Pure.

    `state` and `labels` are the Issue as it is when the run starts, not as the event
    described it. `applied` is the label a `labeled` event applied. `history` is the
    Issue's label applications (`LabelEvent`), read only for a `labeled` event.
    """
    if is_pull_request:
        return Decision([], None, "a pull request; the status axis is kept on Issues only")
    present = status_labels(labels)

    if action == CLOSED:
        if state != CLOSED:
            return Decision([], None, "reopened by the time this run read it; its status is live again")
        return _clear(present, "closed")

    if action != LABELED:
        return Decision([], None, "%s events are not this rule's" % _code(action))
    if not applied:
        return Decision([], None, "the event names no label, so there is nothing to decide")
    if not is_status_label(applied):
        return Decision([], None, "%s is not a status label" % _code(applied))
    if state == CLOSED:
        return _clear(present, "closed when %s was applied" % _code(applied))
    if not present:
        return Decision([], None, "carries no status label, and none is added")
    if len(present) == 1:
        return Decision([], present[0], "carries one status label, %s" % _code(present[0]))

    keep = applied_last(present, history)
    if keep is None:
        why = "the history does not say which of %s is current" % _codes(present)
    else:
        why = "the latest visible application among %s is %s" % (_codes(present), _code(keep))
    return Decision([], keep, why + ". Pause writers and verify the timeline before reconcile-open", True)


def _clear(present, why) -> Decision:
    if not present:
        return Decision([], None, "%s, and carries no status label" % why)
    return Decision(list(present), None, "%s; a closed Issue carries no status label" % why)


def carrying_status(items) -> list:
    """`(number, status labels)` of each closed Issue in a listing that still has one. Pure.

    The REST listing holds pull requests among the Issues; they are dropped, and so is
    anything open, whatever the query asked for.
    """
    found = []
    for item in items:
        if "pull_request" in item or item.get("state") != CLOSED:
            continue
        present = status_labels(label.get("name") for label in item.get("labels") or [])
        if present:
            found.append((int(item["number"]), present))
    return sorted(found)


# ------------------------------------------------------------------------------ forge


def _gh(args):
    # UTF-8 explicitly, not by locale: see the note in machine_pr_guard.py.
    return subprocess.run(["gh", *args], capture_output=True, text=True, encoding="utf-8")


class ForgeError(RuntimeError):
    """A gh call failed with something other than an answer."""


def _failure(result) -> str:
    """The one line of a failed gh call worth printing: the HTTP status, if any."""
    for line in (result.stderr or "").splitlines():
        if "(HTTP " in line or line.startswith("gh: "):
            return line.strip()
    return "gh exit %s" % result.returncode


def _read(gh, args, what):
    result = gh(args)
    if result.returncode:
        raise ForgeError("could not %s: %s" % (what, _failure(result)))
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise ForgeError("could not %s: unreadable answer (%s)" % (what, error)) from error


def _pages(slurped) -> list:
    """`--paginate --slurp` answers one list per page; one flat list, whatever the count."""
    items = []
    for page in slurped or []:
        if isinstance(page, list):
            items.extend(page)
        else:
            items.append(page)
    return items


def read_issue(repo, number, gh=None) -> dict:
    """The Issue as it is now: state, label names, and whether it is a pull request."""
    issue = _read(gh or _gh, ["api", "repos/%s/issues/%d" % (repo, number)], "read #%d" % number)
    return {
        "state": issue.get("state"),
        "labels": [label.get("name") for label in issue.get("labels") or []],
        "is_pull_request": "pull_request" in issue,
    }


def read_history(repo, number, gh=None) -> list:
    """Applications and removals, including removals awaiting a newer application."""
    events = _pages(
        _read(
            gh or _gh,
            ["api", "--paginate", "--slurp", "repos/%s/issues/%d/events?per_page=100" % (repo, number)],
            "read the label history of #%d" % number,
        )
    )
    history = []
    for event in events:
        name = (event.get("label") or {}).get("name")
        kind = event.get("event")
        if kind not in (LABELED, "unlabeled"):
            continue
        if (not name or type(event.get("id")) is not int or
                not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", event.get("created_at") or "")):
            raise ForgeError("incomplete label event for #%d" % number)
        history.append(
            LabelEvent(name, event["created_at"], event["id"],
                       (event.get("actor") or {}).get("login") or "", kind)
        )
    return history


def remove_label(repo, number, name, gh=None) -> bool:
    """Take one label off one Issue: True if this call removed it, False if already gone.

    The name is percent-encoded into the path: it is text anyone with triage access
    chose, and a `/`, `?` or `#` in it must not become part of the URL's structure.
    """
    path = "repos/%s/issues/%d/labels/%s" % (repo, number, urllib.parse.quote(name, safe=""))
    result = (gh or _gh)(["api", "--method", "DELETE", path])
    if not result.returncode:
        return True
    if "(HTTP 404)" in (result.stderr or ""):
        # Already off: a person, a role or an earlier run got there first. The rule holds
        # either way, and removing a label is idempotent by intent.
        return False
    raise ForgeError("could not remove %s from #%d: %s" % (_code(name), number, _failure(result)))


def list_closed_issues(repo, gh=None) -> list:
    return _pages(
        _read(
            gh or _gh,
            ["api", "--paginate", "--slurp", "repos/%s/issues?state=closed&per_page=100" % repo],
            "list the closed Issues",
        )
    )


def open_conflicts(repo, gh=None):
    """Read-only in both modes of batch repair. Include every page."""
    items = _pages(_read(gh or _gh, [
        "api", "--paginate", "--slurp", "repos/%s/issues?state=open&per_page=100" % repo,
    ], "list the open Issues"))
    conflicts = []
    for item in items:
        if "pull_request" in item or item.get("state") != "open":
            continue
        labels = status_labels(label.get("name") for label in item["labels"])
        if len(labels) > 1:
            conflicts.append((int(item["number"]), labels))
    return sorted(conflicts)


def _snapshot(repo, number, gh):
    issue = read_issue(repo, number, gh)
    if issue["state"] != "open" or issue["is_pull_request"]:
        raise ForgeError("reconcile-open requires one open Issue")
    present = status_labels(issue["labels"])
    history = read_history(repo, number, gh)
    keep = applied_last(present, history)
    if keep is None or len(present) != len(set(present)):
        raise ForgeError("missing or inconsistent status history for #%d. Wait and retry dry-run" % number)
    return sorted(present), history, last_applications(history)[keep]


def reconcile_open(repo, number, *, apply=False, writers_paused=False, expect_event=None, gh=None):
    """Local operator procedure only. A read-back failure may follow a partial repair."""
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo) or number < 1:
        raise ForgeError("supply one repository and a positive Issue number")
    if apply and (os.environ.get("GITHUB_ACTIONS") or not writers_paused or not expect_event):
        raise ForgeError("local apply requires --writers-paused and --expect-event EVENT_ID")
    before = _snapshot(repo, number, gh)
    present, history, latest = before
    if expect_event is not None and latest.id != expect_event:
        raise ForgeError("expected event does not match the latest visible status application")
    if _snapshot(repo, number, gh) != before:
        raise ForgeError("Issue or history changed. Stop writers and restart with dry-run")
    others = [name for name in present if name != latest.name]
    evidence = "#%d latest visible status %s (event %d, %s at %s)" % (
        number, _code(latest.name), latest.id, _code(latest.actor), latest.at)
    if not apply:
        return ("%s. Dry run, competing labels %s. Verify the event independently and pause all "
                "writers before --apply --writers-paused --expect-event %d." %
                (evidence, _codes(others), latest.id))
    for name in others:
        if not remove_label(repo, number, name, gh):
            raise ForgeError("status disappeared during repair. Repeat dry-run")
        # This read-back is also the preflight for the next removal. Refuse even
        # an invisible or late event caused by our own preceding request.
        current, events, confirmed = _snapshot(repo, number, gh)
        present.remove(name)
        if (current != present or confirmed != latest or events[:-1] != history
                or events[-1].kind != "unlabeled" or events[-1].name != name):
            raise ForgeError("unexpected label change during repair. Repeat dry-run")
        history = events
    return "%s. Verified sole status. Removed %s." % (evidence, _codes(others))


# ------------------------------------------------------------------------------ runs


class Outcome(NamedTuple):
    number: int
    action: str
    applied: Optional[str]
    state: Optional[str]
    decision: Decision
    kept_by: Optional[LabelEvent]  # the application behind the label that stays
    removed: list
    already_gone: list
    failed: list  # (label, message)
    dry_run: bool


def follow(repo, number, action, applied=None, *, dry_run=False, gh=None) -> Outcome:
    """Apply the rule to one Issue after one `issues` event."""
    gh = gh or _gh
    issue = read_issue(repo, number, gh)
    ambiguous = (action == LABELED and issue["state"] == "open" and not issue["is_pull_request"]
                 and is_status_label(applied) and len(status_labels(issue["labels"])) > 1)
    history = read_history(repo, number, gh) if ambiguous else []
    decision = decide(action, issue["state"], issue["labels"], applied, history, issue["is_pull_request"])
    removed, gone, failed = [], [], []
    if not dry_run and issue["state"] == CLOSED:
        for name in decision.remove:
            try:
                (removed if remove_label(repo, number, name, gh) else gone).append(name)
            except ForgeError as error:
                failed.append((name, str(error)))
    kept_by = last_applications(history).get(decision.keep) if decision.review else None
    return Outcome(number, action, applied, issue["state"], decision, kept_by,
                   removed, gone, failed, dry_run)


class Repaired(NamedTuple):
    number: int
    listed: list  # the status labels the listing showed
    removed: list
    already_gone: list
    failed: list  # (label or None, message)
    note: str  # why nothing was removed, when nothing was


def repair(repo, *, apply=False, gh=None, pause=None):
    """Every closed Issue still carrying a status label: `(found, results)`.

    A dry run lists and returns no results; nothing is removed. Applying re-reads each
    Issue first and decides it exactly as its closure would have: an Issue reopened since
    the listing is left alone.
    """
    gh = gh or _gh
    pause = pause or time.sleep
    found = carrying_status(list_closed_issues(repo, gh))
    if not apply:
        return found, []

    results = []
    mutated = False
    for number, listed in found:
        try:
            issue = read_issue(repo, number, gh)
        except ForgeError as error:
            results.append(Repaired(number, listed, [], [], [(None, str(error))], ""))
            continue
        decision = decide(CLOSED, issue["state"], issue["labels"],
                          is_pull_request=issue["is_pull_request"])
        removed, gone, failed = [], [], []
        for name in decision.remove:
            if mutated:
                pause(PAUSE_SECONDS)
            mutated = True
            try:
                (removed if remove_label(repo, number, name, gh) else gone).append(name)
            except ForgeError as error:
                failed.append((name, str(error)))
        results.append(Repaired(number, listed, removed, gone, failed,
                                "" if decision.remove else decision.reason))
    return found, results


# ------------------------------------------------------------------------------ reports


def _code(text) -> str:
    """Text as inline code in Markdown, a table cell included, whatever it carries."""
    shown = str(text if text is not None else "").replace("`", "'").replace("|", "\\|")
    return "`%s`" % " ".join(shown.split())


def _codes(names) -> str:
    return ", ".join(_code(name) for name in names) or "none"


def _escape(data) -> str:
    """A workflow-command message: the three characters the runner would read as syntax."""
    return str(data).replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def event_summary(outcome, sender="") -> str:
    event = "`%s`" % outcome.action
    if outcome.applied:
        event += " %s" % _code(outcome.applied)
    if sender:
        event += " by %s" % _code(sender)
    lines = ["%s; the Issue is %s now." % (event, outcome.state or "unknown")]
    decision = outcome.decision

    if decision.review and outcome.kept_by:
        who = outcome.kept_by
        lines.append("Last visible event %d applied %s by %s at %s." %
                     (who.id, _code(who.name), _code(who.actor), who.at))

    if outcome.dry_run:
        if decision.remove:
            lines.append("Dry run: would remove %s. %s." % (_codes(decision.remove), _sentence(decision.reason)))
        else:
            lines.append("Dry run: nothing to remove. %s." % _sentence(decision.reason))
    elif decision.remove:
        if outcome.removed:
            lines.append("Removed %s. %s." % (_codes(outcome.removed), _sentence(decision.reason)))
        if outcome.already_gone:
            lines.append("Already gone: %s." % _codes(outcome.already_gone))
        for name, message in outcome.failed:
            lines.append("Failed to remove %s: %s" % (_code(name), message))
    else:
        lines.append("Nothing removed. %s." % _sentence(decision.reason))
    return "### Issue status: #%d\n\n%s\n" % (outcome.number, "\n\n".join(lines))


def notices(outcome, sender="") -> list:
    """Give the operator a bounded recovery path without mutating an open Issue."""
    if outcome.dry_run or not outcome.decision.review:
        return []
    return [warning(outcome.number)]


def warning(number):
    return ("::warning title=Competing status labels::#%d unchanged. Pause writers, check label "
            "history and run scripts/issue_status.py reconcile-open --repo OWNER/REPO "
            "--issue %d --dry-run locally." % (number, number))


def repair_summary(repo, found, results, apply) -> str:
    lines = [
        "### Issue status repair: %s" % (APPLY if apply else DRY_RUN),
        "",
        "%d closed Issue(s) in %s %s a status label (pull requests excluded)."
        % (len(found), _code(repo), "carried" if apply else "still carry"),
    ]
    if not found:
        return "\n".join(lines) + "\n"

    by_number = {result.number: result for result in results}
    lines += ["", "| Issue | Status labels | Result |", "| --- | --- | --- |"]
    for number, listed in found:
        if not apply:
            outcome = "would remove"
        else:
            outcome = _describe(by_number.get(number))
        lines.append("| #%d | %s | %s |" % (number, _codes(listed), outcome))

    if apply:
        removed = sum(len(result.removed) for result in results)
        touched = sum(1 for result in results if result.removed)
        gone = sum(len(result.already_gone) for result in results)
        failed = sum(len(result.failed) for result in results)
        lines += ["", "Removed %d label(s) from %d Issue(s); %d already gone; %d failed."
                  % (removed, touched, gone, failed)]
    else:
        lines += ["", "Dry run: nothing was removed. Dispatch again with `mode: apply` to remove them."]
    return "\n".join(lines) + "\n"


def _describe(result) -> str:
    if result is None:
        return "not reached"
    parts = []
    if result.removed:
        parts.append("removed %s" % _codes(result.removed))
    if result.already_gone:
        parts.append("already gone: %s" % _codes(result.already_gone))
    for name, message in result.failed:
        parts.append("failed%s: %s" % (" (%s)" % _code(name) if name else "", message.replace("|", "\\|")))
    if not parts:
        parts.append("nothing removed: %s" % result.note)
    return "; ".join(parts)


def _sentence(text) -> str:
    return text[:1].upper() + text[1:] if text else text


def publish(text, environ=None) -> None:
    """Print the report, and append it to the step summary when the run has one."""
    environ = os.environ if environ is None else environ
    sys.stdout.write(text)
    path = environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as summary:
            summary.write(text + "\n")


# ------------------------------------------------------------------------------ entry


def _parser():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    commands = parser.add_subparsers(dest="command", required=True)

    event = commands.add_parser("event", help="apply the rule to one Issue after one issues event")
    event.add_argument("--repo", required=True, help="owner/name")
    event.add_argument("--issue", required=True, type=int, help="the Issue the event is about")
    event.add_argument("--action", required=True, help="the event's action: closed or labeled")
    event.add_argument("--applied", default="", help="the label a labeled event applied")
    event.add_argument("--sender", default="", help="who acted, for the summary only")
    event.add_argument("--dry-run", action="store_true", help="decide and report; remove nothing")

    fix = commands.add_parser("repair", help="clean closed Issues and report open conflicts")
    fix.add_argument("--repo", required=True, help="owner/name")
    fix.add_argument("--mode", choices=(DRY_RUN, APPLY), default=DRY_RUN,
                     help="dry-run lists and removes nothing (the default); apply removes")
    single = commands.add_parser("reconcile-open", help="verify one open Issue locally")
    single.add_argument("--repo", required=True, help="owner/name")
    single.add_argument("--issue", required=True, type=int)
    mode = single.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="show latest visible status (default)")
    mode.add_argument("--apply", action="store_true", help="remove older statuses locally")
    single.add_argument("--writers-paused", action="store_true", help="confirm exclusive access")
    single.add_argument("--expect-event", type=int, help="independently verified latest application ID")
    return parser


def main(argv=None) -> int:
    args = _parser().parse_args(argv)

    if args.command == "event":
        try:
            outcome = follow(args.repo, args.issue, args.action, args.applied or None,
                             dry_run=args.dry_run)
        except ForgeError as error:
            print("::error::issue-status: %s" % _escape(error))
            return 1
        publish(event_summary(outcome, args.sender))
        for line in notices(outcome, args.sender):
            print(line)
        return 1 if outcome.failed else 0

    try:
        if args.command == "reconcile-open":
            publish(reconcile_open(args.repo, args.issue, apply=args.apply,
                                   writers_paused=args.writers_paused, expect_event=args.expect_event))
            return 0
        conflicts = open_conflicts(args.repo)
        found, results = repair(args.repo, apply=args.mode == APPLY)
    except ForgeError as error:
        print("::error::issue-status: %s" % _escape(error))
        return 1
    text = repair_summary(args.repo, found, results, args.mode == APPLY)
    for number, labels in conflicts:
        text += "\nOpen #%d unchanged. Check %s with local `reconcile-open --dry-run`.\n" % (number, _codes(labels))
        print(warning(number))
    publish(text)
    return 1 if any(result.failed for result in results) else 0


if __name__ == "__main__":
    sys.exit(main())
