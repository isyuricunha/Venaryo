"""Recover only proven GitHub-hosted macOS allocation failures; never retry build errors."""

import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

REPO = "isyuricunha/Venaryo"
REPO_ID = 1486835197
BRANCH = "Venaryo"
MAX_RETRIES = 10  # Attempts 1..10 may request the next one; attempt 11 is final.
POLL = 60
HANDOFF = 330 * 60  # Below both this job's 345-minute limit and GitHub's 6 hours.
CAPACITY = "The job was not acquired by Runner of type hosted even after multiple attempts"
DESKTOP = ".github/workflows/desktop-release.yml"
ARCHIVE = "release / desktop / Publish verified desktop archive and update feed"
CONTROLLER = "venaryo-macos-capacity.yml"
INDEX = "venaryo-release-index.yml"
POLICY = {
    DESKTOP: ("Desktop Release", {
        "release / desktop / macOS arm64": "macos-15",
        "release / desktop / macOS x64": "macos-15-intel",
    }),
    ".github/workflows/desktop-check.yml": ("Desktop Check", {"check (macos-15)": "macos-15"}),
    ".github/workflows/venaryo-desktop-auth-check.yml": ("Venaryo Desktop auth smoke", {
        "Native synthetic auth (arm64)": "macos-15",
        "Native synthetic auth (x86_64)": "macos-15-intel",
    }),
}
CHECK_URL = re.compile(r"https://api\.github\.com/repos/isyuricunha/Venaryo/check-runs/([1-9][0-9]*)")


class Stop(Exception):
    """No mutation is justified by the current, trusted evidence."""


class ApiError(RuntimeError):
    """A request failed; a write may already have taken effect."""


class GitHub:
    def request(self, path, body=None):
        # Paths are constructed from constants and validated API identifiers, not job output.
        args = ["gh", "api", "--hostname", "github.com", f"repos/{REPO}/{path}"]
        if body is not None:
            args += ["--method", "POST", "--input", "-"]
        for attempt in range(1 if body is not None else 3):
            try:
                proc = subprocess.run(args, capture_output=True, text=True, timeout=30,
                                      input=None if body is None else json.dumps(body))
                if proc.returncode == 0:
                    return json.loads(proc.stdout) if proc.stdout.strip() else None
            except subprocess.TimeoutExpired:
                pass
            if body is None and attempt < 2:
                time.sleep(2 ** attempt)
        # Do not print API bodies, tokens or signed URLs. Never blindly repeat a POST.
        raise ApiError(f"GitHub {'POST' if body is not None else 'GET'} failed: {path.split('?')[0]}")


def positive(value):
    return type(value) is int and value > 0


def canonical(repo):
    return isinstance(repo, dict) and repo.get("id") == REPO_ID and repo.get("full_name") == REPO


def identity(run, run_id, sha):
    policy = POLICY.get(run.get("path"))
    return (positive(run_id) and run.get("id") == run_id and run.get("head_sha") == sha
            and re.fullmatch(r"[0-9a-f]{40}", sha) and positive(run.get("run_attempt"))
            and positive(run.get("run_number")) and positive(run.get("workflow_id"))
            and run.get("event") == "push" and run.get("head_branch") == BRANCH
            and canonical(run.get("repository")) and canonical(run.get("head_repository"))
            and policy and run.get("name") == policy[0])


def rows(api, run):
    result = api.request(f"actions/runs/{run['id']}/attempts/{run['run_attempt']}/jobs?per_page=100")
    jobs = result["jobs"]
    if not jobs or len(jobs) != result["total_count"] or len({j["id"] for j in jobs}) != len(jobs):
        raise Stop("Incomplete or ambiguous attempt job list")
    if not all(positive(j["id"]) and j.get("run_id") == run["id"]
               and j.get("run_attempt") == run["run_attempt"] and j.get("head_sha") == run["head_sha"]
               and j.get("head_branch") == BRANCH for j in jobs):
        raise Stop("Job identity does not match this exact attempt")
    return jobs


def unassigned(job, label):
    return (job.get("status") == "completed" and job.get("conclusion") in ("failure", "cancelled")
            and job.get("labels") == [label] and job.get("steps") == []
            and job.get("runner_id", -1) in (0, None) and job.get("runner_name", "missing") in ("", None))


def annotated(api, job):
    match = CHECK_URL.fullmatch(job.get("check_run_url", ""))
    if not match:
        return False
    cid = int(match[1])
    check = api.request(f"check-runs/{cid}")
    if (check.get("id") != cid or check.get("name") != job["name"] or check.get("head_sha") != job["head_sha"]
            or check.get("status") != "completed" or check.get("conclusion") != job["conclusion"]
            or (check.get("app") or {}).get("id") != 15368 or (check.get("app") or {}).get("slug") != "github-actions"):
        return False
    n = (check.get("output") or {}).get("annotations_count")
    if type(n) is int and n == 0:
        return None  # A carried-over sibling can receive a fresh, empty check.
    if not positive(n) or n > 100:
        return False
    notes = api.request(f"check-runs/{cid}/annotations?per_page=100")
    failures = [note for note in notes if note.get("annotation_level") == "failure"]
    return (len(notes) == n and bool(failures) and all(
        note.get("path") == ".github" and note.get("message") == CAPACITY for note in failures))


def previously_proved(api, run, job, label):
    # A different controller may have taken over a long queue. Recover only a
    # signed-off *identical* untouched interval from this run, never a prior
    # failure with the same name but different timing/provenance.
    for attempt in range(run["run_attempt"] - 1, 0, -1):
        old = [j for j in rows(api, {**run, "run_attempt": attempt})
               if j["name"] == job["name"] and j.get("started_at") == job["started_at"]
               and j.get("completed_at") == job["completed_at"] and unassigned(j, label)]
        if len(old) != 1:
            return False
        decision = annotated(api, old[0])
        if decision is not None:
            return decision
    return False


def targets(api, run, jobs, prior_evidence):
    allowed = POLICY[run["path"]][1]
    if run["path"] == DESKTOP and [j["conclusion"] for j in jobs if j["name"] == ARCHIVE] != ["skipped"]:
        raise Stop("Release publisher is missing, ambiguous or already ran")
    candidates = []
    for job in jobs:
        # The release gate must still be unopened; we do not start a second publication.
        name = job["name"]
        if job.get("status") != "completed":
            raise Stop("Source attempt still has active jobs")
        if job.get("conclusion") in ("skipped", "success"):
            continue
        if name not in allowed or not unassigned(job, allowed[name]):
            raise Stop("Run contains a code failure, cancellation or non-macOS failure")
        # A targeted rerun copies successful and untouched siblings into the new attempt
        # with new check IDs. Keep affirmative evidence only for the *same* unexecuted
        # job/time interval, not merely for a similar job name or label.
        stamp = (name, job.get("started_at"), job.get("completed_at"))
        if not all(stamp[1:]):
            raise Stop("Missing job timestamps")
        decision = annotated(api, job)
        if decision is None:
            decision = stamp in prior_evidence or previously_proved(api, run, job, allowed[name])
        if not decision:
            raise Stop("No matching GitHub Actions capacity annotation")
        prior_evidence.add(stamp)
        candidates.append((name, job["id"]))
    if not candidates or len(set(n for n, _ in candidates)) != len(candidates):
        raise Stop("No uniquely identifiable macOS capacity failure")
    # Two unavailable architectures are recovered one job at a time; never rerun a
    # successful sibling. Prioritize the oldest failure to avoid starving an architecture.
    return min((j for j in jobs if (j["name"], j["id"]) in candidates),
               key=lambda j: (j["completed_at"], j["name"]))["id"]


def supersession(api, run):
    """Return current/wait/obsolete. Documentation-only pushes do not supersede a release."""
    tip = api.request(f"git/ref/heads/{BRANCH}")["object"]["sha"]
    if not re.fullmatch(r"[0-9a-f]{40}", tip):
        raise Stop("Invalid branch tip")
    if tip != run["head_sha"]:
        diff = api.request(f"compare/{run['head_sha']}...{tip}?per_page=1")
        if diff.get("status") != "ahead" or (diff.get("merge_base_commit") or {}).get("sha") != run["head_sha"]:
            return "obsolete"  # e.g. a rewritten branch.
    # Read newest first; never assume the first successful workflow was a publication.
    for page in range(1, 4):
        recent = api.request(f"actions/workflows/{run['workflow_id']}/runs?branch={BRANCH}&per_page=100&page={page}")
        for newer in recent["workflow_runs"]:
            if newer["id"] == run["id"]:
                return "current"
            if newer.get("event") not in ("push", "workflow_dispatch") or newer.get("head_branch") != BRANCH:
                continue
            if not canonical(newer.get("head_repository")) or newer.get("path") != run["path"]:
                continue
            if newer["run_number"] <= run["run_number"]:
                continue
            if run["path"] != DESKTOP:
                return "obsolete"  # A later invocation of the same check replaces this one.
            if newer.get("conclusion") == "cancelled":
                return "obsolete"  # Never undo deliberate cancellation.
            if newer.get("status") != "completed":
                return "wait"  # Eligibility can still be unknown.
            newer_jobs = rows(api, newer)
            if any(j["name"] == "release / version" and j["conclusion"] != "skipped" for j in newer_jobs):
                return "obsolete"
            # Accept only a definitive no-op, never an unknown/failed scope classifier.
            known_noop = sorted((j["name"], j["conclusion"]) for j in newer_jobs) == [
                ("Select desktop release inputs / classify", "success"), ("release", "skipped")]
            if newer["conclusion"] != "success" or not known_noop:
                return "obsolete"
        if len(recent["workflow_runs"]) < 100:
            break
    raise Stop("Source run not found in bounded workflow history")


def ensure_index(api):
    # A GITHUB_TOKEN-triggered recovery need not emit another workflow_run.
    # Reuse the indexer's read-only projection rather than publishing or editing any release.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "release"))
    from release_index import changes
    releases = []
    for page in range(1, 21):
        batch = api.request(f"releases?per_page=100&page={page}")
        releases += batch
        if len(batch) < 100:
            if next(changes(releases), None) is not None:
                api.request(f"actions/workflows/{INDEX}/dispatches", {"ref": BRANCH})
                print("Requested the existing, idempotent release index reconciliation.")
            return
    raise RuntimeError("Release history exceeded the bounded index check")


def manage(api, run_id, expected, sha, continuation=False, *, sleep=time.sleep, clock=time.monotonic,
           now=lambda: dt.datetime.now(dt.timezone.utc)):
    path = f"actions/runs/{run_id}"
    started = clock()
    owned = continuation
    proved = set()
    ack_deadline = None
    while True:
        run = api.request(path)
        if not identity(run, run_id, sha):
            raise Stop("Not a canonical, trusted macOS push workflow")
        actual = run["run_attempt"]
        if ack_deadline is not None and actual == expected - 1:
            if clock() >= ack_deadline:
                raise ApiError("Rerun submission not acknowledged; refusing to send another POST")
            sleep(10)
            continue
        ack_deadline = None
        if actual != expected:
            raise Stop("Stale controller, human rerun or changed attempt")
        if run["status"] == "completed" and run["conclusion"] != "failure":
            if owned and run["conclusion"] == "success" and run["path"] == DESKTOP:
                ensure_index(api)
            raise Stop(f"Source workflow completed: {run['conclusion']}")
        if expected > MAX_RETRIES and run["status"] == "completed":
            raise RuntimeError("All ten additional attempts were used; source workflow is still red")
        created = dt.datetime.fromisoformat(run["created_at"].replace("Z", "+00:00"))
        if now() - created >= dt.timedelta(days=7):
            raise Stop("Recovery window expired (desktop artifact retention is seven days)")
        if clock() - started >= HANDOFF:
            api.request(f"actions/workflows/{CONTROLLER}/dispatches", {
                "ref": BRANCH, "inputs": {"run_id": str(run_id), "attempt": str(expected), "sha": sha},
            })
            print(f"Handed off run {run_id}, attempt {expected}, before the hosted job deadline.")
            return
        if run["status"] != "completed":
            if not owned:
                raise Stop("Original failure is no longer terminal")
            sleep(POLL)
            continue
        if run["conclusion"] != "failure":
            raise Stop("Only failed workflows are eligible")
        target = targets(api, run, rows(api, run), proved)
        state = supersession(api, run)
        if state == "wait":
            sleep(POLL)
            continue
        if state != "current":
            raise Stop("Superseded by a newer relevant workflow or branch")
        # Concurrency serializes controllers; a person or a new push can still race.
        # Refresh supersession and the source attempt again immediately before POST.
        state = supersession(api, run)
        if state == "wait":
            sleep(POLL)
            continue
        if state != "current":
            raise Stop("Superseded before submission")
        fresh = api.request(path)
        if (not identity(fresh, run_id, sha) or fresh["run_attempt"] != expected
                or fresh["status"] != "completed" or fresh["conclusion"] != "failure"):
            raise Stop("Source workflow changed before submission")
        print(f"Retry {expected}/{MAX_RETRIES}: run {run_id}, macOS job {target}; same SHA and dependents.", flush=True)
        try:
            api.request(f"actions/jobs/{target}/rerun", {})
        except ApiError:
            print("POST outcome uncertain; checking the run before any further action.", flush=True)
        owned = True
        expected += 1
        ack_deadline = clock() + 180


def main():
    run_id, attempt = os.environ["RUN_ID"], os.environ["EXPECTED_ATTEMPT"]
    sha = os.environ["EXPECTED_SHA"]
    if (not re.fullmatch(r"[1-9][0-9]{0,17}", run_id) or not re.fullmatch(r"(?:[1-9]|10|11)", attempt)
            or not re.fullmatch(r"[0-9a-f]{40}", sha)):
        raise SystemExit("Invalid recovery input")
    try:
        manage(GitHub(), int(run_id), int(attempt), sha, os.environ["GITHUB_EVENT_NAME"] == "workflow_dispatch")
    except Stop as reason:
        print(reason)


if __name__ == "__main__":
    main()
