"""Integration is an operator action after independent review, never a new verdict."""
import datetime as dt
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import integration_queue as queue

SHA, BASE = "a" * 40, "b" * 40
REPO = "owner/project"
QA = "reviewer"


def comment(text="## Verdict: ACCEPT\n\nHead `" + SHA + "`; base `" + BASE + "`", user=QA):
    return dict(user={"login": user}, body=text, created_at="1", updated_at="1")


def pull():
    return dict(number=7, state="open", title="Fix", draft=False, user={"login": "author"},
                base=dict(ref="master", repo={"full_name": REPO}, sha=BASE),
                head=dict(ref="zen/test", repo={"full_name": REPO}, sha=SHA),
                mergeable_state="clean", mergeable=True, changed_files=1)


class DecisionTests(unittest.TestCase):
    def test_only_exact_independent_head(self):
        self.assertTrue(queue.accepted([comment()], QA, SHA))
        for comments in ([], [comment(user="author")], [comment("quoted\n" + comment()["body"])],
                         [comment("## Verdict: ACCEPT\nHead " + BASE + " previous " + SHA)],
                         [comment("## Verdict: ACCEPT\nHead " + SHA[:8])],
                         [dict(comment(), updated_at="2")],
                         [comment(), comment("## SLOPSTER QA: BLOCKED")],
                         [comment(), comment("## Verdict: REQUEST_CHANGES\nHead " + SHA)]):
            with self.subTest(comments=comments):
                self.assertFalse(queue.accepted(comments, QA, SHA))

    def test_exclude_draft_fork_stacks_machine_and_self_review(self):
        p = pull()
        self.assertTrue(queue.eligible(p, REPO, BASE, QA))
        for changes in (dict(draft=True), dict(state="closed"), dict(number=1348),
                        dict(title="DO NOT MERGE experiment"), dict(user={"login": QA}),
                        dict(head=dict(p["head"], repo=None)), dict(head=dict(p["head"], ref="spec-mirror")),
                        dict(head=dict(p["head"], repo={"full_name": "fork/p"})),
                        dict(base=dict(p["base"], sha=SHA)), dict(base=dict(p["base"], ref="develop"))):
            self.assertFalse(queue.eligible(dict(p, **changes), REPO, BASE, QA))

    def test_policy_paths_and_truncated_files_never_integrate(self):
        safe = [{"filename": "src/test.ts"}]
        self.assertTrue(queue.safe_paths(safe, 1))
        self.assertFalse(queue.safe_paths(safe, 2))
        for path in ("AGENTS.md", "docs/spec/mirror/s", "docs/zendev/schemes.json",
                     "scripts/x", ".github/workflows/ci.yml"):
            self.assertFalse(queue.safe_paths([{"filename": path}], 1))
            self.assertFalse(queue.safe_paths([dict(safe[0], previous_filename=path)], 1))

    def test_exact_native_ci_and_trusted_status(self):
        checks = [dict(name=name, app={"id": 15368}, head_sha=SHA, conclusion="success",
                       status="completed", check_suite={"id": 14}) for name in sorted(queue.JOBS)]
        status = dict(context="mergeability", creator=dict(login="github-actions[bot]", id=41898282),
                      state="success")
        run = dict(path=".github/workflows/ci.yml", event="pull_request", head_sha=SHA,
                   conclusion="success", check_suite_id=14, pull_requests=[pull()])
        self.assertTrue(queue.green(checks, [status], run, SHA, 7, BASE))
        for change in (dict(head_sha=BASE), dict(status="in_progress"), dict(conclusion="failure"),
                       dict(app={"id": 1}), dict(check_suite={"id": 0})):
            self.assertFalse(queue.green([dict(checks[0], **change)] + checks[1:], [status], run, SHA, 7, BASE))
        for change in (dict(conclusion="failure"), dict(path="other.yml"), dict(event="push"),
                       dict(pull_requests=[]), dict(head_sha=BASE)):
            self.assertFalse(queue.green(checks, [status], dict(run, **change), SHA, 7, BASE))
        for statuses in ([], [dict(status, state="pending"), status],
                         [dict(status, creator=dict(login="author", id=1))]):
            self.assertFalse(queue.green(checks, statuses, run, SHA, 7, BASE))
        self.assertFalse(queue.green(checks, [status], run, SHA, 7, SHA))
        self.assertFalse(queue.green(checks[:-1], [status], run, SHA, 7, BASE))
        self.assertFalse(queue.green(checks + checks, [status], run, SHA, 7, BASE))

    def test_body_edit_requires_a_complete_new_suite_on_the_same_head(self):
        run = dict(path=".github/workflows/ci.yml", event="pull_request", head_sha=SHA,
                   status="completed", conclusion="success", check_suite_id=14,
                   run_number=4446, run_started_at="2026-12-14T09:10:00Z", pull_requests=[pull()])
        old = dict(run, check_suite_id=13, run_number=4407, run_started_at="2026-12-14T09:00:00Z")
        status = dict(context="mergeability", creator=dict(login="github-actions[bot]", id=41898282),
                      state="success")
        latest = [dict(name=name, app={"id": 15368}, head_sha=SHA, conclusion="success",
                       status="completed", check_suite={"id": 14}) for name in sorted(queue.JOBS)]
        prior = [dict(c, check_suite={"id": 13}) for c in latest]

        def passes(current=run, previous=old, jobs=latest):
            return queue.green(prior + jobs, [status], current, SHA, 7, BASE, [previous])

        self.assertTrue(passes())
        self.assertTrue(passes(previous=dict(old, conclusion="failure")))
        self.assertFalse(passes(current=dict(run, conclusion="failure")))
        self.assertFalse(passes(jobs=latest[:-1]))
        self.assertFalse(passes(jobs=latest + [latest[0]]))
        self.assertFalse(passes(jobs=latest + [dict(latest[0], check_suite={"id": 99})]))
        for change in (dict(status="in_progress"), dict(run_number=4447), dict(head_sha=BASE),
                       dict(run_started_at="2026-12-14T09:12:00Z"), dict(pull_requests=[]),
                       dict(check_suite_id=14), dict(path="other.yml")):
            with self.subTest(change=change):
                self.assertFalse(passes(previous=dict(old, **change)))


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.queue = queue.Queue(REPO)

    @patch.dict(os.environ, GITHUB_REF="refs/heads/master")
    @patch("subprocess.check_output", return_value="2026-12-15T00:00:00+00:00")
    def test_activation_does_not_relabel_predecessor_records(self, git):
        document = {"active": "scheme/9", "schemes": [
            {"id": "scheme/8", "in_force_from": "2026-09-15T21:21:42Z"},
            {"id": "scheme/9", "in_force_from": ""},
        ]}
        queue.record_pull_request.resolve_activation(queue.schemes.active(document))
        self.assertIn("--first-parent", git.call_args.args[0])
        stamp = queue.record_pull_request.scheme_at
        self.assertEqual(stamp(document, "2026-12-14T23:59:59Z")["id"], "scheme/8")
        self.assertEqual(stamp(document, "2026-12-15T00:00:00Z")["id"], "scheme/9")

    @patch.object(queue, "gh")
    def test_unresolved_or_truncated_threads(self, gh):
        for more, resolved in ((True, True), (False, False)):
            threads = {"pageInfo": {"hasNextPage": more}, "nodes": [{"isResolved": resolved}]}
            pr = {"reviewDecision": None, "reviewThreads": threads, "closingIssuesReferences": {
                "totalCount": 1, "nodes": [{"repository": {"nameWithOwner": REPO}}]}}
            gh.return_value = {"data": {"repository": {"pullRequest": pr}}}
            self.assertFalse(self.queue.clear_reviews(7))

    @patch.object(queue, "gh")
    def test_require_one_real_closure_in_this_repository(self, gh):
        threads = {"pageInfo": {"hasNextPage": False}, "nodes": []}
        with patch.object(self.queue, "pages", return_value=[]):
            for repos in ([], [REPO, REPO], ["elsewhere/repo"], [REPO]):
                links = {"totalCount": len(repos), "nodes": [
                    {"repository": {"nameWithOwner": repo}} for repo in repos]}
                pr = {"reviewDecision": None, "reviewThreads": threads, "closingIssuesReferences": links}
                gh.return_value = {"data": {"repository": {"pullRequest": pr}}}
                self.assertEqual(self.queue.clear_reviews(7), repos == [REPO])

    @patch.object(queue, "gh")
    def test_second_check_and_sha_pin(self, gh):
        gh.return_value = {"merged": True, "sha": BASE}
        with patch.object(self.queue, "verify") as verify, patch.object(self.queue, "master_passed") as master:
            master.return_value = False
            with self.assertRaises(RuntimeError):
                self.queue.integrate(7, SHA, BASE)
            master.return_value = True
            verify.return_value = False
            with self.assertRaises(RuntimeError):
                self.queue.integrate(7, SHA, BASE)
            gh.assert_not_called()
            verify.return_value = True
            self.queue.integrate(7, SHA, BASE)
            gh.assert_called_once()
            self.assertIn("sha=" + SHA, gh.call_args.args)
            self.assertEqual(gh.call_args.kwargs["credential"], "INTEGRATOR_TOKEN")

    @patch.object(queue.Queue, "base", return_value=BASE)
    @patch.object(queue.Queue, "integrate")
    @patch.object(queue.schemes, "load", return_value=queue.schemes.load())
    @patch.object(Path, "read_text")
    def test_only_completed_scheduled_watchdog_can_trigger_integration(self, read, load, integrate, base):
        source = dict(event="schedule", conclusion="success", head_branch="master",
                      path=".github/workflows/zendev-watchdog.yml")
        with patch.object(sys, "argv", ["test", "--merge", "7"]), patch.dict(
                os.environ, GITHUB_REPOSITORY=REPO, GITHUB_EVENT_NAME="workflow_run",
                GITHUB_REF="refs/heads/master", GITHUB_SHA=BASE,
                GITHUB_EVENT_PATH="event.json", CANDIDATE_SHA=SHA):
            for change in (dict(event="workflow_dispatch"), dict(path="other.yml"),
                           dict(head_branch="other"), dict(conclusion="failure")):
                read.return_value = queue.json.dumps({"workflow_run": dict(source, **change)})
                with self.assertRaises(RuntimeError):
                    queue.main()
            integrate.assert_not_called()
            read.return_value = queue.json.dumps({"workflow_run": source})
            queue.main()
            integrate.assert_called_once_with(7, SHA, BASE)

    @patch.object(queue.Queue, "base", return_value=BASE)
    @patch.object(queue.Queue, "integrate")
    def test_no_manual_or_stale_master_merge(self, integrate, base):
        with patch.object(sys, "argv", ["test", "--merge", "7"]):
            for event, ref, sha in (("workflow_run", "refs/heads/other", BASE),
                                    ("workflow_dispatch", "refs/heads/master", BASE),
                                    ("push", "refs/heads/master", BASE),
                                    ("workflow_run", "refs/heads/master", SHA)):
                with patch.dict(os.environ, GITHUB_REPOSITORY=REPO, GITHUB_EVENT_NAME=event,
                                GITHUB_REF=ref, GITHUB_SHA=sha, CANDIDATE_SHA=SHA):
                    with self.assertRaises(RuntimeError):
                        queue.main()
        integrate.assert_not_called()

    def test_measure_once_on_idle_and_only_in_repair_mode(self):
        for repair, state, count in ((False, "completed", 0), (True, "in_progress", 0),
                                     (True, "completed", 1)):
            with patch.object(self.queue, "dispatch") as dispatch, patch.object(self.queue, "get") as get:
                get.side_effect = [[], [], {"workflow_runs": [{"status": state}]}]
                self.assertFalse(self.queue.measure([pull(), pull()], repair))
                self.assertEqual(dispatch.call_count, count)

    @patch.object(queue, "gh")
    def test_recover_missing_records_once_and_require_readback(self, gh):
        now = dt.datetime(2026, 12, 14, tzinfo=dt.timezone.utc)
        record = dict(number=7, closed_at="2026-12-13T23:59:59Z")
        with patch.object(self.queue, "get", return_value=[record]), patch.object(self.queue, "dispatch") as dispatch:
            gh.return_value = {"truncated": False, "tree": []}
            self.assertFalse(self.queue.ledger(False, now))
            dispatch.assert_not_called()
            self.assertFalse(self.queue.ledger(True, now))
            dispatch.assert_called_once_with("pr-ledger", number=7)
            gh.return_value["tree"] = [dict(type="blob", path="pulls/2026/12/20261213T235959Z-7.json")]
            self.assertTrue(self.queue.ledger(True, now))
            self.assertEqual(dispatch.call_count, 1)
            gh.return_value["truncated"] = True
            with self.assertRaises(RuntimeError):
                self.queue.ledger(True, now)

    def test_only_trusted_watchdog_completion_with_separate_credentials(self):
        root = Path(__file__).resolve().parents[2]
        text = (root / ".github/workflows/integration-queue.yml").read_text(encoding="utf-8")
        self.assertIn('workflows: ["ZenDev scheduling watchdog", "CI"]', text)
        self.assertNotIn("pull_request_target:", text)
        self.assertNotIn("pull_request:", text)
        job = text.split("  reconcile:", 1)[1]
        self.assertIn("github.ref == 'refs/heads/master'", job)
        self.assertIn("permission-contents: read", job)
        self.assertIn("persist-credentials: false", job)
        self.assertNotIn("ref:", job)
        self.assertEqual(job.count("vars.ZENDEV_AUTO_MERGE != 'false'"), 2)
        self.assertEqual(job.count("if: github.event_name == 'workflow_run' && github.event.workflow_run.event == 'schedule'"), 2)
        self.assertLess(job.index("integration_queue.py --repair"), job.index("ZENDEV_ACCEPTOR_APP_PRIVATE_KEY"))

    def test_master_push_only_reconciles_closures(self):
        with patch.object(sys, "argv", ["test", "--closures"]), patch.dict(
                os.environ, GITHUB_REPOSITORY=REPO, GITHUB_REF="refs/heads/master",
                GITHUB_SHA=BASE, GITHUB_EVENT_NAME="push"), patch.object(queue.Queue, "base", return_value=BASE), \
                patch.object(queue.Queue, "ledger") as ledger, patch.object(queue.Queue, "candidate") as candidate:
            queue.main()
            self.assertTrue(ledger.call_args.args[0])
            os.environ["GITHUB_EVENT_NAME"] = "workflow_dispatch"
            with self.assertRaises(RuntimeError):
                queue.main()
            candidate.assert_not_called()

    def test_watchdog_recovers_without_a_ci_event_and_waits_for_readback(self):
        bot = {"id": 41898282, "login": "github-actions[bot]"}
        status = dict(context="mergeability", creator=bot, state="pending")
        idle = {"workflow_runs": []}
        pr = pull()
        with patch.object(self.queue, "get") as get, patch.object(self.queue, "dispatch") as dispatch:
            get.side_effect = [[], idle, [status], {"mergeable": None}, [status], {"mergeable": True}, idle,
                               [dict(status, state="failure")], {"mergeable": False}]
            self.assertFalse(self.queue.measure([pr], True))
            dispatch.assert_called_once_with("mergeability")
            self.assertFalse(self.queue.measure([pr], True))
            self.assertEqual(dispatch.call_count, 1)
            self.assertFalse(self.queue.measure([pr], True))
            self.assertEqual(dispatch.call_count, 2)
            # A real conflict is measured. It cannot grant that PR a green gate.
            self.assertTrue(self.queue.measure([pr], True))
            self.assertEqual(dispatch.call_count, 2)
            pr["head"]["sha"] = "c" * 40
            get.side_effect = [[], idle, [dict(status, state="success")], {"check_runs": []}]
            with patch.object(self.queue, "pages", return_value=[]):
                self.assertFalse(self.queue.measure([pr], True))
                self.assertTrue(self.queue.measure([pr], True))
            self.assertEqual(dispatch.call_count, 3)
            self.assertIn(pr["head"]["sha"], get.call_args.args[0])

    def test_untrusted_or_stale_green_and_interrupted_update_are_repaired(self):
        status = dict(context="mergeability", state="success", created_at="2026-12-01T00:00:00Z",
                      creator={"id": 41898282, "login": "github-actions[bot]"})
        with patch.object(self.queue, "get") as get, patch.object(self.queue, "dispatch") as dispatch:
            get.side_effect = [[dict(status, creator={})], [status], [dict(status, state="failure")],
                               pull(), {"behind_by": 2}, {"workflow_runs": [
                                   {"status": "in_progress", "run_started_at": "2020-01-01T00:00:00Z"}]}]
            self.assertFalse(self.queue.measure([pull()] * 3, True, "2026-12-02T00:00:00Z"))
            dispatch.assert_called_once_with("mergeability")

    def test_zen_repair_replays_only_unprocessed_local_edits(self):
        now = dt.datetime.now(dt.timezone.utc)
        fork = pull()
        fork["head"]["repo"]["full_name"] = "fork/repo"
        with patch.object(queue.pr_target, "edit_state", side_effect=["pending", "pending", "refused",
                                                                       "absent"]) as state, \
                patch.object(self.queue, "dispatch") as dispatch:
            for repair in (False, True, True, True):
                self.queue.edits([fork, pull()], repair, now)
            dispatch.assert_called_once_with("zen-edit", number=7, sha=SHA)
            self.assertEqual(state.call_count, 4)

    def test_rotating_batches_do_not_starve_newer_closures(self):
        now = dt.datetime.now(dt.timezone.utc)
        items = list(range(10))
        batches = [queue.batch(items, now + dt.timedelta(minutes=15 * i)) for i in range(4)]
        self.assertTrue(all(len(b) == 3 for b in batches))
        self.assertEqual(set().union(*batches), set(items))

    @patch.dict(os.environ, GITHUB_REF="refs/heads/master")
    @patch("subprocess.check_output", return_value="2026-12-15T00:00:00+00:00")
    def test_scheme_10_activation_preserves_history_and_has_no_paid_role(self, git):
        doc = queue.schemes.load()
        active = queue.schemes.active(doc)
        queue.record_pull_request.resolve_activation(active)
        self.assertIn('"active": "scheme/10"', git.call_args.args[0])
        stamp = queue.record_pull_request.scheme_at
        self.assertEqual(stamp(doc, "2026-12-14T12:00:16Z")["id"], "scheme/9")
        self.assertEqual(stamp(doc, "2026-12-15T00:00:00Z")["id"], "scheme/10")
        self.assertTrue(all(r["model"] is None for r in active["roles"].values()))

    def test_partial_outage_preserves_independent_repairs_and_blocks_integration(self):
        with patch.object(self.queue, "pages", return_value=[pull()]), \
                patch.object(self.queue, "get", return_value={"committer": {"date": "2026-12-01"}}), \
                patch.object(self.queue, "measure", side_effect=RuntimeError("unavailable")), \
                patch.object(self.queue, "edits") as edits, patch.object(self.queue, "ledger") as ledger, \
                patch.object(self.queue, "verify") as verify:
            with self.assertRaisesRegex(RuntimeError, "measurement"):
                self.queue.candidate(BASE, True)
            edits.assert_called_once()
            ledger.assert_called_once()
            verify.assert_not_called()

    def test_late_green_gets_evidence_once_and_no_integration_without_independent_accept(self):
        status = dict(context="mergeability", creator=dict(id=41898282, login="github-actions[bot]"),
                      state="success", created_at="2026-12-14T12:00:00Z")
        jobs = [dict(name=name, status="completed", conclusion="success") for name in queue.JOBS]
        comments = []

        def pages(path):
            if path.startswith("pulls?"):
                return [pull()]
            return [] if "files?" in path else comments

        def get(path):
            if path.startswith("git/commits/"):
                return {"committer": {"date": "2026-12-14T11:00:00Z"}}
            return [status] if "statuses?" in path else {"check_runs": jobs}

        with patch.object(self.queue, "pages", side_effect=pages), patch.object(self.queue, "get", side_effect=get), \
                patch.object(self.queue, "dispatch") as dispatch, patch.object(self.queue, "ledger", return_value=True), \
                patch.object(self.queue, "master_passed", return_value=True), patch.object(self.queue, "verify") as verify:
            self.assertIsNone(self.queue.candidate(BASE, True))
            comments.append(comment("## Head evidence\n" + SHA, queue.head_evidence.MACHINE_LOGIN))
            self.assertIsNone(self.queue.candidate(BASE, True))
            dispatch.assert_called_once_with("head-evidence", sha=SHA)
            verify.assert_not_called()
            comments.append(comment(user=self.queue.reviewer))
            verify.return_value = True
            self.assertEqual(self.queue.candidate(BASE, True), (7, SHA))
            verify.assert_called_once_with(7, SHA, BASE)

    @patch.object(queue.Queue, "base", return_value=BASE)
    @patch.object(queue.Queue, "reconcile")
    @patch.object(queue.Queue, "candidate")
    @patch.object(queue.Queue, "integrate")
    @patch.object(queue.schemes, "load", return_value=queue.schemes.load())
    @patch.object(Path, "read_text")
    def test_only_current_master_ci_can_repair_during_a_schedule_gap(self, read, load, merge, pick, scan, base):
        source = dict(event="push", path=".github/workflows/ci.yml", head_branch="master",
                      head_sha=BASE, conclusion="failure")
        with patch.object(sys, "argv", ["test", "--catch-up"]), patch.dict(
                os.environ, GITHUB_REPOSITORY=REPO, GITHUB_EVENT_NAME="workflow_run",
                GITHUB_REF="refs/heads/master", GITHUB_SHA=BASE, GITHUB_EVENT_PATH="event.json"):
            for change in (dict(event="pull_request"), dict(head_branch="other"), dict(head_sha=SHA),
                           dict(path="other.yml")):
                read.return_value = queue.json.dumps({"workflow_run": dict(source, **change)})
                with self.assertRaises(RuntimeError):
                    queue.main()
            read.return_value = queue.json.dumps({"workflow_run": source})
            queue.main()
            scan.assert_called_once_with(BASE, True)
            for args in (["--repair"], ["--merge", "7"]):
                with patch.object(sys, "argv", ["test", *args]), self.assertRaises(RuntimeError):
                    queue.main()
            pick.assert_not_called()
            merge.assert_not_called()
