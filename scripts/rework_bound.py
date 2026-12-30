"""Mark an open PR once for researcher review after independent refusals (#771).

Only the descriptor owner can trigger this. The forge writes the label first,
then its own receipt. A failed run can be retried from its original event.
No automatic close, verdict, merge or change of authority is involved.
"""

import argparse
import re
import subprocess

import integration_queue
import machine_pr_guard
import record_pull_request as ledger
import schemes

LABEL = "status:needs-decision"


def bound(document):
    active = schemes.active(document)
    if not active or not isinstance(active.get("verdict_owner"), str) or not active["verdict_owner"].strip():
        raise ValueError("Missing active verdict owner")
    if type(active.get("rework_limit")) is not int or active["rework_limit"] < 1:
        raise ValueError("Invalid active rework limit")
    return active["verdict_owner"], active["rework_limit"]


def refusals(comments, owner, trigger):
    """Apply the queue's exact owner, unedited heading and full-head checks.

    Only conversation verdicts count under the current scheme. The ledger
    merges duplicate observations and preserves the source of each round.
    """
    authenticated = []
    triggered = False
    for comment in comments:
        if ((comment.get("user") or {}).get("login") != owner or not comment.get("created_at")
                or comment["created_at"] != comment.get("updated_at")):
            continue
        text = (comment.get("body") or "").strip()
        verdict = integration_queue.VERDICT.match(text)
        if not verdict or not integration_queue.HEAD.match(text[verdict.end():].lstrip()):
            continue
        authenticated.append(comment)
        if comment["id"] == trigger and verdict[1] == "REQUEST_CHANGES":
            triggered = True
    if not triggered:
        return []
    decisions = ledger.owner_verdicts([], authenticated, owner)
    return [v["item"]["id"] for v in decisions if v["state"] == "CHANGES_REQUESTED"]


def marked(comment):
    user = comment.get("user") or {}
    return (user.get("login") == "github-actions[bot]" and user.get("id") == 41898282
            and (comment.get("body") or "").startswith(ledger.REWORK_HANDOFF))


def message(repo, number, ids, owner, limit):
    lines = [
        ledger.REWORK_HANDOFF, "",
        f"The active rework limit is {limit}. Here are the refusals from `{owner}`.", "",
    ]
    for i, comment_id in enumerate(ids, 1):
        lines.append(f"{i}. [Refusal {i}](https://github.com/{repo}/pull/{number}#issuecomment-{comment_id})")
    lines += [
        "", "The researcher should name the current head in one `## Researcher review:` comment.",
        "", "- **CONTINUE** if the findings are within scope.",
        "- **NARROW** to file and link a separate issue for each out-of-scope finding.",
        "- **CLOSE** to summarize the findings, close the PR and return the issue to `status:ready`.",
        "", "The independent verdict and all required checks still apply. This mark only requests review.",
    ]
    return "\n".join(lines)


def follow(repo, number, trigger, document, api):
    owner, limit = bound(document)
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo) or min(number, trigger) < 1:
        raise ValueError("Expected repository, PR number and comment ID")
    path = f"repos/{repo}/pulls/{number}"
    issue = f"repos/{repo}/issues/{number}"
    pull = api(path)
    if (pull["number"] != number or pull["state"] != "open" or pull["base"]["ref"] != "master"
            or pull["base"]["repo"]["full_name"] != repo or pull["user"]["login"] == owner
            or not pull["head"]["repo"] or pull["head"]["repo"]["full_name"] != repo
            or machine_pr_guard.classify(pull["head"]["ref"]) is not None):
        return "Outside the review queue"
    pages = api(f"{issue}/comments?per_page=100", "--paginate", "--slurp")
    comments = [c for page in pages for c in page]
    if (len(comments) != pull["comments"] or len({c["id"] for c in comments}) != len(comments)
            or any(type(c["id"]) is not int or c["id"] <= 0 for c in comments)
            or trigger not in {c["id"] for c in comments}):
        raise ValueError("Incomplete PR conversation. Retry this event when reads agree")
    if any(marked(c) for c in comments):
        return "Already handed to the researcher"
    ids = refusals(comments, owner, trigger)
    if len(ids) < limit:
        return "No qualifying trigger or below the bound"
    body = message(repo, number, ids, owner, limit)
    current = api(path)
    if (current["state"] != "open" or current["comments"] != len(comments)
            or current["head"]["sha"] != pull["head"]["sha"]):
        raise ValueError("PR changed before marking. Recheck the event")
    if LABEL not in {item["name"] for item in current["labels"]}:
        labels = api(f"{issue}/labels", "--method", "POST", "-f", f"labels[]={LABEL}")
        if LABEL not in {item["name"] for item in labels}:
            raise ValueError("Rework label was not applied")
    receipt = api(f"{issue}/comments", "--method", "POST", "-f", f"body={body}")
    if not marked(receipt):
        raise ValueError("Unconfirmed handoff. Inspect the PR conversation before retrying")
    return "Marked for researcher review"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--pull", type=int, required=True)
    parser.add_argument("--comment", type=int, required=True)
    args = parser.parse_args()
    try:
        print(follow(args.repo, args.pull, args.comment, schemes.load(), integration_queue.gh))
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
        print(f"::error::Rework check failed ({type(error).__name__}). Check PR #{args.pull} before retrying.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
