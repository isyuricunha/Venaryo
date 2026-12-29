#!/usr/bin/env python3
"""Hermetic release selection, freshness stamp and Pages authorization tests."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("release_snapshot", HERE / "release-snapshot.py")
snapshot = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(snapshot)
WORKFLOW = (snapshot.ROOT / ".github/workflows/venaryo-demo-pages.yml").read_text()
SHA = "a"*40


def row(num, tag, names=(), body="Release notes", date="2026-12-29T01:00:00Z"):
    return {"id": num, "tag_name": tag, "draft": False, "prerelease": False,
            "published_at": date, "body": body, "assets": [
                {"name": name, "size": 123 + i, "state": "uploaded", "digest": "sha256:" + str(i % 10)*64,
                 "browser_download_url": f"{snapshot.BASE}/download/{tag}/{name}"}
                for i, name in enumerate(names)]}


def pages():
    desktop = snapshot.installer_names("desktop","0.1.22")
    android = snapshot.installer_names("android","0.1.38")
    tv = snapshot.installer_names("tv","1.0.0") + ["SHA256SUMS"]
    # Out-of-order page dates and higher draft/pre-release versions must
    # not win. The authenticated current update feeds have no history entry.
    return [[
        row(1,"venaryo-v1.27.0",date="2026-12-29T03:00:00Z"),
        row(2,"desktop-v0.1.21",date="2026-12-29T03:00:00Z"),
        row(3,"venaryo-v1.27.0.20261229065237-android-v0.1.38",android),
        row(4,"venaryo-desktop",desktop),
        row(5,"venaryo-android",android),
        {**row(6,"venaryo-tv-v99.0.0"), "draft": True},
        {**row(7,"venaryo-tv-v88.0.0"), "prerelease": True},
    ],[
        row(8,"venaryo-tv-v1.0.0",tv,body="<!-- venaryo-downloads:start -->\nGenerated index\n<!-- venaryo-downloads:end -->\n\nTV notes <!-- internal -->"),
        row(9,"venaryo-v1.28.0"),
        row(10,"venaryo-v1.28.0.20261229071001-desktop-v0.1.22",desktop),
        row(11,"venaryo-android-v0.1.25"),
        row(12,"android-v0.1.24"),
        row(13,"venaryo-tv-v0.1.0")
    ]]


def stamp(raw):
    match = re.search(r"^  RELEASE_CATALOG_JQ: >-\n((?:    .*\n)+)", WORKFLOW, re.M)
    assert match
    expression = " ".join(line.strip() for line in match.group(1).splitlines())
    return subprocess.check_output(["jq","-cS",expression], input=json.dumps(raw), text=True)


class Catalog(unittest.TestCase):
    def test_latest_immutable_aliases_and_validated_current_feeds(self):
        data=snapshot.catalog(pages())
        self.assertEqual(data["schemaVersion"],1)
        self.assertEqual({p:r["version"] for p,r in data["latest"].items()},
                         {"server":"1.28.0","desktop":"0.1.22","android":"0.1.38","tv":"1.0.0"})
        self.assertEqual(set(data["latest"]["tv"]["assets"]),
                         {"venaryo-webos-1.0.0.ipk","venaryo-tizen-1.0.0-unsigned.wgt","venaryo-roku-1.0.0.zip","SHA256SUMS"})
        self.assertEqual(len(data["latest"]["desktop"]["assets"]),12)
        self.assertEqual(len(data["latest"]["android"]["assets"]),3)
        for p,r in data["latest"].items():
            self.assertTrue(r["url"].endswith(r["tag"]))
            self.assertTrue(all(f"/download/{r['tag']}/" in url for url in r["assets"].values()))
        self.assertEqual(data["latest"]["tv"]["notes"],"TV notes")
        self.assertEqual([r["version"] for r in data["history"]["tv"]],["1.0.0","0.1.0"])
        self.assertEqual([r["version"] for r in data["history"]["android"]],["0.1.38","0.1.25","0.1.24"])

    def test_only_a_feed_mismatch_is_reported_as_retryable(self):
        mismatch = pages()
        mismatch[0][3]["assets"][0].update(digest="sha256:" + "f"*64)
        absent = pages()
        absent[0][3]["assets"].pop()
        broken = pages()
        broken[1][2]["assets"].pop()
        for raw, code in ((pages(), 0), (mismatch, 75), (absent, 75), (broken, 1)):
            with tempfile.TemporaryDirectory() as folder:
                source = Path(folder, "raw.json")
                source.write_text(json.dumps(raw))
                run = subprocess.run(["python3", "-B", str(HERE / "release-snapshot.py"), str(source),
                                      str(Path(folder, "out.json"))], capture_output=True)
                self.assertEqual(run.returncode, code, run.stderr)

    def test_refresh_retries_only_the_transient_exit_code(self):
        step = WORKFLOW.split("        id: refresh\n", 1)[1].split("        run: |\n", 1)[1]
        step = step.split("      - name:", 1)[0]
        script = "\n".join(line[10:] for line in step.splitlines())
        for codes, ok, calls in (("0", True, 1), ("75 75 0", True, 3), ("1", False, 1), ("75", False, 16)):
            with tempfile.TemporaryDirectory() as folder:
                fake = (f'codes=({codes}); n=0\n'
                        'gh() { echo "[[]]"; }\nsleep() { :; }\n'
                        'python3() { local c=${codes[$n]:-${codes[-1]}}; n=$((n+1)); echo "$n" > calls; return "$c"; }\n')
                run = subprocess.run(["bash", "-c", fake + script], cwd=folder, capture_output=True,
                                     env={**os.environ, "RUNNER_TEMP": folder, "GITHUB_OUTPUT": str(Path(folder, "out")),
                                          "RELEASE_CATALOG_JQ": "."})
                self.assertEqual(run.returncode == 0, ok, run.stderr)
                self.assertEqual(int(Path(folder, "calls").read_text()), calls)

    def test_refuse_incomplete_or_conflicting_installer_without_false_fallback(self):
        mutations = [
            lambda p: p[1][2]["assets"].pop(),
            lambda p: p[1][2]["assets"][0].update(state="starter"),
            lambda p: p[1][2]["assets"][0].update(size=0),
            lambda p: p[1][2]["assets"][0].update(browser_download_url="https://untrusted.invalid/file"),
            lambda p: p[0][3]["assets"][0].update(digest="sha256:"+"f"*64),
            lambda p: p[0].pop(3),
            lambda p: p[1].append(row(15,"desktop-v0.1.22")),
            lambda p: p[1].append(copy.deepcopy(p[0][0])),
            lambda p: p[1][0].update(body="<!-- venaryo-downloads:start -->missing"),
        ]
        for mutation in mutations:
            p=pages(); mutation(p)
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                snapshot.catalog(p)

    def test_new_tv_release_requires_all_three_apks_and_feed(self):
        version = "1.0.1"
        names = snapshot.installer_names("tv", version) + [
            f"venaryo-android-tv-{abi}-{version}.apk" for abi in ("arm64-v8a", "armeabi-v7a", "universal")
        ] + ["android-tv-update.json"]
        raw = pages()
        raw[1].append(row(16, "venaryo-tv-v1.0.1", names))
        current = snapshot.catalog(raw)["latest"]["tv"]
        self.assertEqual(current["version"], version)
        self.assertEqual(set(current["assets"]), set(names))
        for name in names:
            invalid = copy.deepcopy(raw)
            invalid[1][-1]["assets"] = [a for a in invalid[1][-1]["assets"] if a["name"] != name]
            with self.subTest(name=name), self.assertRaises(ValueError):
                snapshot.catalog(invalid)

    def test_stamp_ignores_concurrent_index_and_tracks_real_changes(self):
        raw=pages()
        before=stamp(raw)
        changed=copy.deepcopy(raw)
        changed[1][0]["body"]="<!-- venaryo-downloads:start -->\nNew table\n<!-- venaryo-downloads:end -->\n\nTV notes <!-- internal -->"
        self.assertEqual(stamp(changed),before)
        changed[1][0]["body"] += " changed"
        self.assertNotEqual(stamp(changed),before)
        changed=copy.deepcopy(raw); changed[1][0]["assets"][0]["digest"]="sha256:"+"a"*64
        self.assertNotEqual(stamp(changed),before)
        changed=copy.deepcopy(raw);changed[0].append({**row(16,"venaryo-tv-v90.0.0"),"draft":True})
        self.assertEqual(stamp(changed),before)
        changed=copy.deepcopy(raw);changed[0].append(row(16,"venaryo-v1.29.0"))
        self.assertNotEqual(stamp(changed),before)

    def test_snapshot_deterministic_under_pagination_order(self):
        raw=pages()
        reverse=[list(reversed(page)) for page in reversed(raw)]
        self.assertEqual(snapshot.catalog(raw),snapshot.catalog(reverse))
        self.assertEqual(stamp(raw),stamp(reverse))


class Authorization(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder=Path(self.temp.name)
        self.event=self.folder/"event.json"
        self.output=self.folder/"output.txt"
        self.job_response=self.folder/"jobs.json"
        gh=self.folder/"gh"
        gh.write_text("#!/usr/bin/env bash\nset -euo pipefail\n"
                      '[[ "$*" == "api --hostname github.com repos/isyuricunha/Venaryo/actions/runs/123/attempts/1/jobs?per_page=100" ]]\n'
                      'cat "$FIXTURE_JOBS"\n')
        gh.chmod(0o700)
        auth=WORKFLOW.split("  authorize:\n",1)[1].split("\n  validate:",1)[0]
        shell=auth.split("        run: |\n",1)[1]
        self.shell="\n".join(line[10:] for line in shell.splitlines() if line.strip())

    def verify(self, path, job, *, run_event="push", job_conclusion="success", event_name="workflow_run",
               repo_id=1486835197, branch="Venaryo", run_conclusion="success", given_ref="refs/heads/Venaryo", head=SHA):
        self.event.write_text(json.dumps({"action":"completed","workflow_run":{
            "id":123,"run_attempt":1,"path":path,"event":run_event,"conclusion":run_conclusion,
            "head_branch":branch,"head_repository":{"full_name":"isyuricunha/Venaryo","id":repo_id},"head_sha":SHA}}))
        self.job_response.write_text(json.dumps({"total_count":1,"jobs":[
            {"name":job,"conclusion":job_conclusion,"status":"completed","head_sha":head}]}))
        self.output.unlink(missing_ok=True)
        env=dict(os.environ, PATH=str(self.folder)+os.pathsep+os.environ["PATH"], FIXTURE_JOBS=str(self.job_response),
                 GITHUB_REPOSITORY="isyuricunha/Venaryo", GITHUB_REPOSITORY_ID="1486835197",
                 GITHUB_REF=given_ref, GITHUB_EVENT_NAME=event_name,
                 GITHUB_EVENT_PATH=str(self.event), GITHUB_OUTPUT=str(self.output))
        subprocess.run(["bash","-c",self.shell],env=env,check=True)
        return self.output.read_text().strip()

    def test_trusted_completed_publication_refreshes_pages(self):
        for path,job,event in (
            ("release.yml","ghcr / publish","workflow_run"),
            ("android-release.yml","release / android / build","push"),
            ("desktop-release.yml","release / desktop / Publish verified desktop archive and update feed","workflow_dispatch"),
            ("smart-tv-release.yml","publish","push"),
        ):
            self.assertEqual(self.verify(".github/workflows/"+path,job,run_event=event),"publish=true")
        self.assertEqual(self.verify("unused","unused",event_name="push"),"publish=true")

    def test_untrusted_or_scope_only_runs_do_not_refresh(self):
        for override in (
            {"job_conclusion":"skipped"},{"repo_id":1},{"branch":"main"},{"run_event":"pull_request"},
            {"run_conclusion":"failure"},{"given_ref":"refs/heads/Main"},{"head":"b"*40},
            {"event_name":"pull_request"},
        ):
            with self.subTest(override=override):
                self.assertEqual(self.verify(".github/workflows/smart-tv-release.yml","publish",**override),"publish=false")
        self.assertEqual(self.verify(".github/workflows/other.yml","publish"),"publish=false")


if __name__ == "__main__":
    unittest.main()
