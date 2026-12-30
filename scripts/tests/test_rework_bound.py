"""The only mutations allowed by #771 are one PR label and one receipt."""

import pathlib
import re
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import rework_bound as mark  # noqa: E402

REPO = "owner/project"
SCHEMES = {"active": "today", "schemes": [
    {"id": "yesterday", "verdict_owner": "someone", "rework_limit": 1},
    {"id": "today", "verdict_owner": "reviewer", "rework_limit": 3},
]}
SHA = "b" * 40


def refusal(n, login="reviewer", **overrides):
    at = f"2026-12-01T10:{n * 5:02d}:00Z"
    comment = dict(user={"login": login, "id": 321}, id=n, created_at=at, updated_at=at,
                   body=f"## Verdict: REQUEST_CHANGES\n\nHead {n:040x}")
    return {**comment, **overrides}


class Forge:
    def __init__(self):
        self.comments = [refusal(1), refusal(2), refusal(3)]
        self.pull = dict(number=19, state="open", user={"login": "author"},
                         base=dict(ref="master", repo={"full_name": REPO}),
                         head=dict(ref="zen/fix", sha=SHA, repo={"full_name": REPO}),
                         labels=[{"name": "priority:high"}])
        self.writes = []
        self.interrupt = False

    def __call__(self, *args):
        path = f"repos/{REPO}/issues/19"
        if args == (f"repos/{REPO}/pulls/19",):
            return dict(self.pull, comments=len(self.comments))
        if args == (f"{path}/comments?per_page=100", "--paginate", "--slurp"):
            return [self.comments[:2], self.comments[2:]]
        if args == (f"{path}/labels", "--method", "POST", "-f", "labels[]=status:needs-decision"):
            self.writes.append("label")
            self.pull["labels"].append({"name": mark.LABEL})
            return self.pull["labels"]
        if (len(args) == 5 and args[:4] == (f"{path}/comments", "--method", "POST", "-f")
                and args[4].startswith("body=")):
            if self.interrupt:
                raise OSError("interrupted after label")
            self.writes.append("comment")
            result = dict(id=777, user={"login": "github-actions[bot]", "id": 41898282}, body=args[4][5:])
            self.comments.append(result)
            return result
        raise AssertionError(f"Forbidden API call {args}")

    def follow(self, trigger=3, schemes=SCHEMES):
        return mark.follow(REPO, 19, trigger, schemes, self)


class BoundTests(unittest.TestCase):
    def test_exact_bound_links_each_round_once_and_only_marks_once(self):
        forge = Forge()
        forge.follow()
        forge.follow()
        forge.comments.append(refusal(4))
        forge.follow(4)
        self.assertEqual(forge.writes, ["label", "comment"])
        self.assertEqual([x["name"] for x in forge.pull["labels"]], ["priority:high", mark.LABEL])
        body = forge.comments[3]["body"]
        self.assertTrue(body.startswith("## Rework bound reached"))
        for n in (1, 2, 3):
            self.assertEqual(body.count(f"https://github.com/{REPO}/pull/19#issuecomment-{n}"), 1)
        for action in ("CONTINUE", "NARROW", "CLOSE"):
            self.assertIn(action, body)
        self.assertEqual(mark.ledger.closed_reason({"merged_at": None}, forge.comments), "other")
        for record in mark.ledger.verdicts([], forge.comments, "reviewer"):
            self.assertEqual(set(record), {"at", "source", "state"})

    def test_descriptor_selects_both_the_owner_and_the_limit(self):
        forge = Forge()
        forge.comments.pop()
        forge.follow(2)
        self.assertEqual(forge.writes, [])
        forge.comments.append(refusal(3, "someone"))
        forge.follow()
        self.assertEqual(forge.writes, [])
        forge.follow(schemes=dict(SCHEMES, active="yesterday"))
        self.assertEqual(forge.writes, ["label", "comment"])

    def test_reject_bad_descriptors_before_any_write(self):
        forge = Forge()
        for limit in (None, 0, True, 2.5):
            with self.assertRaises(ValueError):
                forge.follow(schemes={"active": "x", "schemes": [
                    dict(id="x", verdict_owner="reviewer", rework_limit=limit)]})
        with self.assertRaises(ValueError):
            forge.follow(schemes=dict(SCHEMES, active="missing"))
        self.assertEqual(forge.writes, [])

    def test_retired_owner_cannot_supply_a_round_or_trigger_the_new_scheme(self):
        forge = Forge()
        forge.comments = [refusal(1, "someone"), refusal(2), refusal(3)]
        forge.follow()
        self.assertEqual(forge.writes, [])
        forge.comments.append(refusal(4))
        forge.follow(1)
        self.assertEqual(forge.writes, [])
        forge.follow(4)
        self.assertEqual(forge.writes, ["label", "comment"])
        self.assertNotIn("#issuecomment-1)", forge.comments[-1]["body"])

    def test_no_spoofed_edited_quoted_accepting_or_short_verdicts(self):
        for c in (refusal(3, "reviewer[bot]"), refusal(3, "author"), refusal(3, updated_at="later"),
                  refusal(3, body="Quoted below\n" + refusal(3)["body"]),
                  refusal(3, body="## Verdict: ACCEPT\nHead " + SHA),
                  refusal(3, body="## Verdict: REQUEST_CHANGES\nHead abcdef"),
                  refusal(3, body="## SLOPSTER QA: FINDING\nHead " + SHA)):
            with self.subTest(comment=c):
                forge = Forge()
                forge.comments[-1] = c
                forge.follow(2)
                self.assertEqual(forge.writes, [])

    def test_other_authors_cannot_trigger_an_old_handoff_or_forge_a_receipt(self):
        forge = Forge()
        forge.comments.extend([refusal(4, "author"), refusal(5, body=mark.ledger.REWORK_HANDOFF,
                               user={"login": "github-actions[bot]", "id": 17})])
        forge.follow(4)
        self.assertEqual(forge.writes, [])
        forge.follow()
        self.assertEqual(forge.writes, ["label", "comment"])

    def test_duplicate_round_and_incomplete_pagination_fail_closed(self):
        forge = Forge()
        forge.comments[-1] = dict(refusal(2), id=3)
        forge.follow()
        self.assertEqual(forge.writes, [])
        forge.comments.append(refusal(3))
        with self.assertRaises(ValueError):
            forge.follow()
        self.assertEqual(forge.writes, [])

    def test_interruption_after_label_recovers_without_reapplying(self):
        forge = Forge()
        forge.interrupt = True
        with self.assertRaises(OSError):
            forge.follow()
        forge.interrupt = False
        forge.follow()
        forge.follow()
        self.assertEqual(forge.writes, ["label", "comment"])

    def test_closed_machine_fork_and_self_review_excluded(self):
        for state, ref, repo, author in (("closed", "feature", REPO, "author"),
                                         ("open", "spec-mirror", REPO, "author"),
                                         ("open", "feature", "fork/project", "author"),
                                         ("open", "feature", REPO, "reviewer")):
            forge = Forge()
            forge.pull.update(state=state, user={"login": author},
                              head=dict(ref=ref, sha=SHA, repo={"full_name": repo}))
            forge.follow()
            self.assertEqual(forge.writes, [])

    def test_workflow_uses_default_branch_only_and_a_serial_per_pr_job(self):
        body = (ROOT / ".github/workflows/rework-bound.yml").read_text(encoding="utf-8")
        self.assertIn("issue_comment:\n    types: [created]", body)
        self.assertIn("github.ref == 'refs/heads/master'", body)
        self.assertIn("github.event.issue.pull_request", body)
        self.assertIn("group: rework-bound-${{ github.event.issue.number }}", body)
        self.assertIn("cancel-in-progress: false", body)
        self.assertEqual(re.findall(r"^\s*([\w-]+): write$", body, re.M), ["pull-requests"])
        self.assertIn("permissions: {}", body)
        self.assertIn("contents: read", body)
        self.assertEqual(re.findall(r"^\s*ref: (.+)$", body, re.M), ["refs/heads/master"])
        self.assertIn("persist-credentials: false", body)
        self.assertIn("python scripts/rework_bound.py", body)
        self.assertIn("COMMENT_ID: ${{ github.event.comment.id }}", body)
        self.assertNotIn("${{", body.split("run: |", 1)[1])
        for forbidden in ("pull_request_target", "secrets.", "create-github-app-token"):
            self.assertNotIn(forbidden, body)


if __name__ == "__main__":
    unittest.main()
