"""Bind a master workflow to a live PR. CI provides identifiers, never executable input."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess


def local_zen(pr, repo):
    return (pr["state"] == "open" and pr["base"]["ref"] == "master"
            and pr["base"]["repo"]["full_name"] == repo
            and (pr["head"]["repo"] or {}).get("full_name") == repo
            and pr["head"]["ref"].startswith("zen/"))


def refusal_marker(sha):
    return f"<!-- zen-edit-refused:{sha} -->"


def edit_state(pr, pages):
    n = pr["number"]
    files = pages(f"pulls/{n}/files?per_page=100")
    if not any(f["status"] != "removed" and re.fullmatch(r"\.zen/edits/[^/\r\n]+\.edit", f["filename"])
               for f in files):
        return "absent"
    marker = refusal_marker(pr["head"]["sha"])
    for comment in pages(f"issues/{n}/comments?per_page=100"):
        if ((comment.get("user") or {}).get("login") == "zendev-machine[bot]"
                and comment["body"].rstrip().endswith(marker)
                and comment["body"].startswith("## zen-edit: not applied")):
            return "refused"
    return "pending"


def resolve(event, payload, repo, get, edit=False):
    """Missing or ambiguous CI associations are for the next watchdog sweep."""
    if payload["repository"]["full_name"] != repo:
        return None
    if event == "workflow_run":
        run = payload["workflow_run"]
        links = run.get("pull_requests") or []
        if (run["event"] != "pull_request" or run["path"] != ".github/workflows/ci.yml"
                or run["repository"]["full_name"] != repo or len(links) != 1):
            return None
        link = links[0]
        n, sha = link["number"], run["head_sha"]
        if link["head"]["sha"] != sha or link["base"]["ref"] != "master":
            return None
    elif event == "workflow_dispatch" and edit:
        inputs = payload["inputs"]
        if not re.fullmatch("[1-9][0-9]*", inputs["number"]):
            return None
        n, sha = int(inputs["number"]), inputs["sha"]
    else:
        return None
    if type(n) is not int or n <= 0 or not re.fullmatch("[0-9a-f]{40}", sha):
        return None
    pr = get(f"pulls/{n}")
    head = pr["head"]
    if (pr["number"] != n or pr["state"] != "open" or pr["base"]["ref"] != "master"
            or pr["base"]["repo"]["full_name"] != repo or head["sha"] != sha
            or not head["repo"] or re.search(r"[\r\n]", head["ref"])):
        return None
    if event == "workflow_run" and (
            head["ref"] != run["head_branch"]
            or head["repo"]["full_name"] != (run["head_repository"] or {}).get("full_name")):
        return None
    if edit and not local_zen(pr, repo):
        return None
    return pr


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--edit", action="store_true")
    args = parser.parse_args()
    if os.environ["GITHUB_REF"] != "refs/heads/master":
        raise RuntimeError("master only")
    repo = os.environ["GITHUB_REPOSITORY"]

    def get(path, *options):
        return json.loads(subprocess.check_output(
            ["gh", "api", f"repos/{repo}/{path}", *options], timeout=60, encoding="utf-8"))

    def pages(path):
        return [row for page in get(path, "--paginate", "--slurp") for row in page]

    payload = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    pr = resolve(os.environ["GITHUB_EVENT_NAME"], payload, repo, get, args.edit)
    if not pr or (args.edit and edit_state(pr, pages) != "pending"):
        print("No current target. The watchdog checks open heads independently.")
        return
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as out:
        print(f"number={pr['number']}\nsha={pr['head']['sha']}\nref={pr['head']['ref']}", file=out)
        if args.edit:
            print("marker=" + refusal_marker(pr["head"]["sha"]), file=out)


if __name__ == "__main__":
    main()
