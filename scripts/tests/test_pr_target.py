"""A workflow completion is a hint, never permission to edit an arbitrary branch."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pr_target as target

SHA = "a" * 40
REPO = "owner/project"


class TargetTests(unittest.TestCase):
    def setUp(self):
        repo = {"full_name": REPO}
        self.pr = dict(number=7, state="open", head=dict(sha=SHA, ref="zen/test", repo=repo),
                       base=dict(ref="master", repo=repo))
        self.run = dict(event="pull_request", path=".github/workflows/ci.yml", head_sha=SHA,
                        repository=repo, head_repository=repo, head_branch="zen/test",
                        pull_requests=[self.pr])
        self.payload = dict(repository=repo, workflow_run=self.run, inputs=dict(number="7", sha=SHA))

    def resolve(self, event="workflow_run", edit=True):
        return target.resolve(event, self.payload, REPO, lambda path: self.pr, edit)

    def test_require_the_live_ci_head_even_after_failed_ci(self):
        self.run["conclusion"] = "failure"
        self.assertEqual(self.resolve(), self.pr)
        self.assertEqual(self.resolve("workflow_dispatch"), self.pr)
        self.assertIsNone(self.resolve("workflow_dispatch", edit=False))
        self.pr = dict(self.pr, head=dict(self.pr["head"], sha="b" * 40))
        self.assertIsNone(self.resolve())
        self.assertIsNone(self.resolve("workflow_dispatch"))

    def test_reject_ambiguous_moved_or_unrelated_events(self):
        for key, value in (("event", "push"), ("path", "other.yml"), ("pull_requests", []),
                           ("pull_requests", [self.pr, self.pr]), ("head_sha", SHA + "\nref=bad"),
                           ("repository", {"full_name": "other/repo"}), ("head_branch", "zen/moved")):
            with self.subTest(key=key):
                self.payload["workflow_run"] = dict(self.run, **{key: value})
                self.assertIsNone(self.resolve(edit=False))
        self.payload["inputs"]["number"] = "7\nsha=bad"
        self.assertIsNone(self.resolve("workflow_dispatch"))

    def test_forks_closed_heads_and_non_zen_are_never_edited(self):
        for key, value in (("ref", "claude/work"), ("ref", "zen/test\nref=master"),
                           ("repo", None), ("repo", {"full_name": "fork/project"})):
            self.pr["head"][key] = value
            self.assertIsNone(self.resolve("workflow_dispatch"))
            self.setUp()
        self.pr["state"] = "closed"
        self.assertIsNone(self.resolve())
        self.pr.update(state="open", base=dict(ref="release"))
        self.assertIsNone(self.resolve("workflow_dispatch"))

    def test_only_a_machine_refusal_on_this_sha_stops_replay(self):
        file = dict(filename=".zen/edits/fix.edit", status="added")
        comments = []

        def state():
            return target.edit_state(self.pr, lambda path: [file] if "files?" in path else comments)

        self.assertEqual(state(), "pending")
        comments.append(dict(user=dict(login="author"),
                             body="## zen-edit: not applied\n" + target.refusal_marker(SHA)))
        self.assertEqual(state(), "pending")
        comments[0]["user"]["login"] = "zendev-machine[bot]"
        self.assertEqual(state(), "refused")
        self.pr["head"]["sha"] = "b" * 40
        self.assertEqual(state(), "pending")
        file["status"] = "removed"
        self.assertEqual(state(), "absent")
