"""Hermetic tests for the macOS capacity controller. No token, network or API writes."""

from copy import deepcopy
from datetime import datetime, timezone
import importlib.util
import io
from contextlib import redirect_stdout
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("recover", Path(__file__).with_name("retry-macos-capacity.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
SHA, TIP = "a" * 40, "b" * 40
OWNER = {"id": m.REPO_ID, "full_name": m.REPO}
RUN = {"id": 22, "path": m.DESKTOP, "name": "Desktop Release", "event": "push",
       "head_repository": OWNER, "repository": OWNER, "head_sha": SHA, "head_branch": m.BRANCH,
       "workflow_id": 31, "run_number": 27, "run_attempt": 1, "status": "completed",
       "conclusion": "failure", "created_at": "2026-01-01T00:00:00Z"}
NOW = datetime(2026, 1, 1, 6, tzinfo=timezone.utc)
MAC = "release / desktop / macOS arm64"


def job(i, name, conclusion, labels, **kw):
    return dict(id=i, run_attempt=1, run_id=22, head_sha=SHA, head_branch=m.BRANCH, status="completed",
                name=name, conclusion=conclusion, labels=labels, runner_id=0, runner_name="", steps=[],
                started_at="2026-01-01T00:00:00Z", completed_at="2026-01-01T00:15:01Z",
                check_run_url=f"https://api.github.com/repos/{m.REPO}/check-runs/{i}", **kw)


def defaults():
    return [job(90, MAC, "cancelled", ["macos-15"]), job(91, m.ARCHIVE, "skipped", ["ubuntu-24.04"]),
            job(92, "release / desktop / Windows arm64", "success", ["windows-11-arm"])]


class API:
    def __init__(self):
        self.run, self.jobs = deepcopy(RUN), defaults()
        self.posts, self.reads, self.newer = [], [], []
        self.tip, self.diff = SHA, {"status": "ahead", "merge_base_commit": {"sha": SHA}}
        self.change = lambda: None
        self.check = {}
        self.notes = [{"annotation_level": "notice", "path": ".github", "message": "capacity constraints"},
                      {"annotation_level": "failure", "path": ".github", "message": m.CAPACITY}]
        self.newer_jobs = []
        self.wall = 0
        self.reported_count = None
        self.releases = []

    def sleep(self, delay):
        self.wall += delay

    def request(self, path, body=None):
        if body is not None:
            self.posts.append((path, body))
            if path.startswith("actions/jobs/"):
                self.change()
            return None
        self.reads.append(path)
        if path == "actions/runs/22":
            return deepcopy(self.run)
        if "/attempts/" in path and "/jobs?" in path:
            jobs = self.jobs if path.startswith("actions/runs/22/") else self.newer_jobs
            return {"total_count": len(jobs) if self.reported_count is None else self.reported_count,
                    "jobs": deepcopy(jobs)}
        if path.startswith("git/ref/"):
            return {"object": {"sha": self.tip}}
        if path.startswith("compare/"):
            return self.diff
        if path.startswith("actions/workflows/"):
            return {"workflow_runs": [*self.newer, self.run]}
        if path.startswith("releases?"):
            return self.releases
        if "/annotations?" in path:
            return self.notes
        if path.startswith("check-runs/"):
            cid = int(path.split("/")[1])
            j = next(j for j in self.jobs if j["id"] == cid)
            return {**{"id": cid, "name": j["name"], "head_sha": SHA, "status": "completed",
                       "conclusion": j["conclusion"], "app": {"id": 15368, "slug": "github-actions"},
                       "output": {"annotations_count": len(self.notes)}}, **self.check}
        raise AssertionError(f"Unexpected read: {path}")

    def finish(self):
        self.run.update(run_attempt=self.run["run_attempt"] + 1, conclusion="success")

    def manage(self, attempt=1, continuation=False):
        with redirect_stdout(io.StringIO()):
            try:
                m.manage(self, 22, attempt, SHA, continuation, sleep=self.sleep,
                         clock=lambda: self.wall, now=lambda: NOW)
            except m.Stop as exc:
                return str(exc)


class RecoveryTests(unittest.TestCase):
    def test_observed_cancelled_mac_is_retried_once_on_the_same_run(self):
        a = API()
        a.change = a.finish
        with patch.object(m, "ensure_index") as index:
            self.assertIn("success", a.manage())
            index.assert_called_once_with(a)
        self.assertEqual(a.posts, [("actions/jobs/90/rerun", {})])
        self.assertTrue(any("/attempts/1/jobs?" in p for p in a.reads))

    def test_three_exact_workflows_and_both_architectures(self):
        for path, (workflow, labels) in m.POLICY.items():
            for name, label in labels.items():
                with self.subTest(name=name):
                    a = API()
                    a.run.update(path=path, name=workflow)
                    a.jobs[0].update(name=name, labels=[label])
                    self.assertTrue(m.identity(a.run, 22, SHA))
                    self.assertEqual(m.targets(a, a.run, m.rows(a, a.run), set()), 90)

    def test_fail_closed_when_any_other_failure_or_an_untrusted_job_exists(self):
        cases = [
            ("runner_id", 88), ("runner_name", "hosted"), ("steps", [{"name": "Compile"}]),
            ("labels", ["self-hosted", "macos-15"]), ("labels", ["windows-latest"]),
            ("name", "macOS arm64"), ("conclusion", "timed_out"),
            ("check_run_url", "https://example.org/check-runs/90"), ("completed_at", None),
            ("head_sha", TIP), ("run_id", 777), ("run_attempt", 2),
        ]
        for field, value in cases:
            with self.subTest(field=field, value=value):
                a = API()
                a.jobs[0][field] = value
                a.manage()
                self.assertEqual(a.posts, [])
        for patch_job in [(1, {"conclusion": "success"}), (2, {"conclusion": "failure"}),
                          (2, {"conclusion": "cancelled"}), (0, {"status": "in_progress"})]:
            a = API()
            a.jobs[patch_job[0]].update(patch_job[1])
            a.manage()
            self.assertEqual(a.posts, [])

    def test_only_trusted_complete_checks_match(self):
        for check, notes in [
            ({"app": {"id": 99, "slug": "github-actions"}}, None),
            ({"app": {"id": 15368, "slug": "third-party"}}, None),
            ({"head_sha": TIP}, None), ({"name": "other job"}, None),
            ({"conclusion": "success"}, None), ({"output": {"annotations_count": 110}}, None),
            ({}, []), ({}, [{"annotation_level": "warning", "message": m.CAPACITY, "path": ".github"}]),
            ({}, [{"annotation_level": "failure", "message": "npm test failed", "path": ".github"}]),
            ({}, [{"annotation_level": "failure", "message": m.CAPACITY, "path": "file.js"}]),
            ({}, [{"annotation_level": "failure", "message": m.CAPACITY, "path": ".github"},
                  {"annotation_level": "failure", "message": "compiler failed", "path": ".github"}]),
        ]:
            with self.subTest(check=check, notes=notes):
                a = API()
                a.check = check
                if notes is not None:
                    a.notes = notes
                a.manage()
                self.assertEqual(a.posts, [])
        a = API()
        a.reported_count = 120
        a.manage()
        self.assertEqual(a.posts, [])

    def test_exact_repo_branch_workflow_status_and_attempt(self):
        for field, value in [
            ("id", 99), ("path", "desktop-release.yml"), ("name", "Desktop Build"),
            ("event", "pull_request"), ("event", "workflow_dispatch"), ("head_branch", "main"),
            ("head_sha", TIP), ("repository", {"id": m.REPO_ID, "full_name": "org/fork"}),
            ("head_repository", {"id": 100, "full_name": m.REPO}),
            ("run_attempt", 2), ("conclusion", "cancelled"), ("conclusion", "success"),
            ("status", "queued"), ("status", "in_progress"),
        ]:
            with self.subTest(field=field):
                a = API()
                a.run[field] = value
                a.manage()
                self.assertEqual(a.posts, [])

    def test_mixed_unavailability_recovers_only_positively_proven_jobs(self):
        a = API()
        a.jobs.append(job(93, "release / desktop / macOS x64", "cancelled", ["macos-15-intel"]))
        def update():
            target = int(a.posts[-1][0].split("/")[2])
            a.run["run_attempt"] += 1
            for j in a.jobs:
                j["run_attempt"] += 1
                if j["id"] == target:
                    j["conclusion"] = "success"
            if len(a.posts) == 2:
                a.run["conclusion"] = "success"
        a.change = update
        with patch.object(m, "ensure_index"):
            self.assertIn("success", a.manage())
        self.assertEqual(a.posts, [("actions/jobs/90/rerun", {}), ("actions/jobs/93/rerun", {})])

    def test_copy_with_empty_check_rebuilds_proof_only_for_identical_interval(self):
        for kind in ("identical", "different_time", "other_app", "new_failure"):
            with self.subTest(kind=kind):
                a = API()
                a.run["run_attempt"] = 2
                old_jobs = deepcopy(a.jobs)
                for j in a.jobs:
                    j["run_attempt"] = 2
                    j["id"] += 100
                    j["check_run_url"] = f"https://api.github.com/repos/{m.REPO}/check-runs/{j['id']}"
                if kind == "different_time":
                    old_jobs[0]["started_at"] = "2025-12-31T23:59:59Z"
                real = a.request
                def copied(path, body=None):
                    if "/attempts/1/jobs?" in path:
                        return {"jobs": old_jobs, "total_count": len(old_jobs)}
                    if path == "check-runs/190":
                        info = real(path)
                        if kind != "new_failure":
                            info["output"] = {"annotations_count": 0}
                        if kind == "other_app":
                            info["app"] = {"id": 1, "slug": "other"}
                        return info
                    if path == "check-runs/190/annotations?per_page=100":
                        return [{"annotation_level": "failure", "path": ".github", "message": "test failed"},
                                {"annotation_level": "notice", "path": ".github", "message": "capacity"}]
                    if path == "check-runs/90":
                        return {**real("check-runs/190"), "id": 90}
                    return real(path, body)
                a.request = copied
                if kind == "identical":
                    self.assertEqual(m.targets(a, a.run, a.jobs, set()), 190)
                else:
                    with self.assertRaises(m.Stop):
                        m.targets(a, a.run, a.jobs, set())

    def test_ten_additional_attempts_not_ten_total(self):
        a = API()
        def fail_again():
            a.run["run_attempt"] += 1
            for j in a.jobs:
                j["run_attempt"] = a.run["run_attempt"]
                j["id"] += 100
                j["check_run_url"] = f"https://api.github.com/repos/{m.REPO}/check-runs/{j['id']}"
                j["completed_at"] = f"2026-01-01T00:{a.run['run_attempt']:02d}:01Z"
        a.change = fail_again
        with self.assertRaisesRegex(RuntimeError, "ten additional"):
            a.manage()
        self.assertEqual(a.run["run_attempt"], 11)
        self.assertEqual(len(a.posts), 10)
        self.assertTrue(all(path.startswith("actions/jobs/") for path, body in a.posts))

    def test_uncertain_post_reconciled_but_never_repeated(self):
        for applied in (False, True):
            a = API()
            def uncertain():
                if applied:
                    a.finish()
                raise m.ApiError("lost response")
            a.change = uncertain
            with patch.object(m, "ensure_index"):
                if applied:
                    self.assertIn("success", a.manage())
                else:
                    with self.assertRaisesRegex(m.ApiError, "not acknowledged"):
                        a.manage()
            self.assertEqual(len(a.posts), 1)

    def test_stale_event_or_manual_race_is_a_noop(self):
        a = API()
        original = a.request
        def race(path, body=None):
            if path == "actions/runs/22" and path in a.reads:
                a.run["run_attempt"] += 1
            return original(path, body)
        a.request = race
        a.manage()
        self.assertEqual(a.posts, [])

    def test_newer_push_arriving_after_first_supersession_check_prevents_post(self):
        a = API()
        a.run.update(path=".github/workflows/desktop-check.yml", name="Desktop Check")
        a.jobs = [job(90, "check (macos-15)", "cancelled", ["macos-15"])]
        newer = {**a.run, "id": 23, "run_number": 28, "head_sha": TIP,
                 "status": "in_progress", "conclusion": None}
        original = a.request
        def race(path, body=None):
            if path.startswith("actions/workflows/") and path in a.reads:
                a.newer = [newer]
                a.tip = TIP
            return original(path, body)
        a.request = race
        self.assertIn("Superseded before submission", a.manage())
        self.assertEqual(a.posts, [])

    def test_supersession_uses_real_release_scope_not_any_new_push(self):
        a = API()
        a.tip = TIP
        a.newer = [{**a.run, "id": 23, "run_number": 28, "head_sha": TIP, "conclusion": "success"}]
        a.newer_jobs = [job(99, "Select desktop release inputs / classify", "success", ["ubuntu-24.04"]),
                        job(97, "release", "skipped", [])]
        for j in a.newer_jobs:
            j.update(run_id=23, head_sha=TIP)
        self.assertEqual(m.supersession(a, a.run), "current")  # e.g. a README-only push.
        a.newer_jobs.append({**a.newer_jobs[0], "id": 98, "name": "renamed publisher"})
        self.assertEqual(m.supersession(a, a.run), "obsolete")
        a.newer_jobs[-1]["name"] = "release / version"
        self.assertEqual(m.supersession(a, a.run), "obsolete")
        a.newer[0]["status"] = "in_progress"
        self.assertEqual(m.supersession(a, a.run), "wait")
        a.diff["status"] = "diverged"
        self.assertEqual(m.supersession(a, a.run), "obsolete")

    def test_baton_only_watches_same_attempt_and_sha(self):
        a = API()
        a.run["status"] = "queued"
        def advance(_):
            a.wall = m.HANDOFF
        a.sleep = advance
        self.assertIsNone(a.manage(continuation=True))
        self.assertEqual(a.posts, [(f"actions/workflows/{m.CONTROLLER}/dispatches",
            {"ref": "Venaryo", "inputs": {"run_id": "22", "attempt": "1", "sha": SHA}})])

    def test_only_reconcile_a_stale_index(self):
        a = API()
        a.releases = [{"tag_name": f"{p}-v1.0.0", "body": "", "id": i, "draft": False,
                       "prerelease": False, "published_at": "2026-01-01T00:00:00Z"}
                      for i, p in enumerate(("venaryo", "desktop", "android"), 1)]
        m.ensure_index(a)
        self.assertEqual(a.posts, [(f"actions/workflows/{m.INDEX}/dispatches", {"ref": "Venaryo"})])
        import release_index
        for release, body in release_index.changes(a.releases):
            release["body"] = body
        m.ensure_index(a)
        self.assertEqual(len(a.posts), 1)


if __name__ == "__main__":
    unittest.main()
