"""Offline tests for the GitHub release to Microsoft Store handoff."""
from copy import deepcopy
from io import BytesIO
import os
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile

import microsoft_store as store


TAG = "v1.0.0-beta.16"
NAME = f"Desk2D-{TAG}-win-x64.msix"
NOTES = {"da": "Ny udgave", "en": "New release"}


class StoreTest(unittest.TestCase):
    def setUp(self):
        # Keep simulated submission results out of the live workflow log.
        output = patch("builtins.print")
        output.start()
        self.addCleanup(output.stop)
        self.run = {
            "path": ".github/workflows/release.yml", "event": "push", "conclusion": "success",
            "head_repository": {"full_name": "org/repo"}, "head_sha": "abc", "head_branch": TAG,
        }
        self.published = {
            "id": "1", "status": "Published", "targetPublishMode": "Immediate",
            "applicationPackages": [{"architecture": "x64", "version": "0.99.12.0",
                                     "fileName": "previous.msix", "fileStatus": "Uploaded"}],
            "listings": {lang: {"baseListing": {"title": "Desk2D"}} for lang in ("da", "en", "en-us")},
            "notesForCertification": "Keep this", "pricing": {"test": True},
        }
        self.draft = dict(deepcopy(self.published), id="2", status="PendingCommit", fileUploadUrl="test")
        self.app = {"pendingApplicationSubmission": None}

    def test_release_event(self):
        def candidate(**changes):
            return store.release_tag({"workflow_run": dict(self.run, **changes)}, "org/repo", "abc", TAG[1:])
        self.assertEqual(candidate(), TAG)
        for change in (dict(head_repository={"full_name": "fork/repo"}), dict(head_sha="different"),
                       dict(path="other.yml"), dict(conclusion="failure"), dict(event="workflow_dispatch"),
                       dict(head_branch="v1.0.0-beta.18")):
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                candidate(**change)

    @patch.object(store.time, "sleep")
    @patch.object(store, "github")
    def test_dispatch_waits_for_verified_tag_run(self, github, sleep):
        event = {"action": "desk2d-store-release", "client_payload": {"run_id": 42}}
        run = dict(self.run, id=42, status="completed")
        github.side_effect = [dict(run, status="in_progress", conclusion=None), run]
        self.assertEqual(store.verified_release(event, "org/repo", "abc", TAG[1:]), (TAG, "abc"))
        sleep.assert_called_once_with(5)
        self.assertEqual([call.args for call in github.call_args_list], [("actions/runs/42",)] * 2)

    @patch.object(store, "github")
    def test_dispatch_does_not_trust_payload(self, github):
        event = {"action": "desk2d-store-release", "client_payload": {"run_id": 42},
                 "workflow_run": self.run}
        for value in (True, -1, "42", "../commits", None):
            with self.assertRaises(RuntimeError):
                store.verified_release(dict(event, client_payload={"run_id": value}), "org/repo", "abc", TAG[1:])
        github.assert_not_called()
        run = dict(self.run, id=42, status="completed")
        for change in (dict(id=41), dict(path="other"), dict(event="workflow_dispatch"),
                       dict(conclusion="failure"), dict(head_sha="other"), dict(head_branch="main")):
            github.return_value = dict(run, **change)
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                store.verified_release(event, "org/repo", "abc", TAG[1:])

    @patch.object(store, "github")
    def test_main_may_be_one_automation_child_ahead(self, github):
        # beta.37: the release ran on the tag commit, then main got one CI-only fix on top.
        event = {"action": "desk2d-store-release", "client_payload": {"run_id": 42}}
        run = dict(self.run, id=42, status="completed", head_sha="tag")
        child = {"parents": [{"sha": "tag"}],
                 "files": [{"status": "modified", "filename": ".github/workflows/ci.yml"}]}
        allowed = ([{"status": "modified", "filename": ".github/workflows/ci.yml"}],
                   [{"status": "added", "filename": ".github/workflows/new.yml"}],
                   [{"status": "modified", "filename": "scripts/microsoft_store.py"},
                    {"status": "modified", "filename": "scripts/test_microsoft_store.py"}])
        for files in allowed:
            github.side_effect = [run, dict(child, files=files)]
            with self.subTest(files=files):
                self.assertEqual(store.verified_release(event, "org/repo", "main", TAG[1:]), (TAG, "tag"))
                self.assertEqual(github.call_args.args, ("commits/main",))
        rejected = {
            "two commits ahead": dict(child, parents=[{"sha": "between"}]),
            "side branch": dict(child, parents=[{"sha": "elsewhere"}]),
            "merge commit": dict(child, parents=[{"sha": "tag"}, {"sha": "other"}]),
            "app code": dict(child, files=[{"status": "modified", "filename": ".github/workflows/ci.yml"},
                                           {"status": "modified", "filename": "src/App.tsx"}]),
            "release build script": dict(child, files=[{"status": "modified", "filename": "scripts/build-msix.ps1"}]),
            "docs": dict(child, files=[{"status": "modified", "filename": "docs/VERSIONING_AND_RELEASES.md"}]),
            "lookalike path": dict(child, files=[{"status": "modified", "filename": ".githubx/ci.yml"}]),
            "renamed": dict(child, files=[{"status": "renamed", "filename": ".github/ci.yml",
                                           "previous_filename": "src/App.tsx"}]),
            "removed": dict(child, files=[{"status": "removed", "filename": ".github/workflows/ci.yml"}]),
            "no files": dict(child, files=[]),
        }
        for case, commit in rejected.items():
            github.side_effect = [run, commit]
            with self.subTest(case=case), self.assertRaisesRegex(RuntimeError, "Release must match main"):
                store.verified_release(event, "org/repo", "main", TAG[1:])

    def test_manual_versions(self):
        for tag in ("v1.0.0-beta.12", "v1.0.0-beta.15", "v1.0.0-beta.016", "v1.0.0-rc.17"):
            run = dict(self.run, head_branch=tag)
            with self.subTest(tag=tag), self.assertRaises(RuntimeError):
                store.release_tag({"workflow_run": run}, "org/repo", "abc", tag[1:])
        self.assertEqual(store.msix_version(TAG), (0, 99, 16, 0))
        future = dict(self.run, head_branch="v1.0.0-beta.17")
        self.assertEqual(store.release_tag({"workflow_run": future}, "org/repo", "abc", "1.0.0-beta.17"),
                         future["head_branch"])
        self.assertEqual(store.msix_version("v1.0.0"), (1, 0, 0, 0))
        self.assertEqual(store.msix_version("v1.2.0-beta.3"), (1, 1, 9003, 0))

    @patch.dict(os.environ, {"MSIX_IDENTITY_NAME": "test", "MSIX_PUBLISHER": "CN=test"})
    def test_manifest(self):
        def verify(identity):
            data = BytesIO()
            with ZipFile(data, "w") as archive:
                archive.writestr("AppxManifest.xml", f"<Package><Identity {identity}/></Package>")
            store.verify_package(data.getvalue(), store.msix_version(TAG))
        identity = 'Name="test" Publisher="CN=test" ProcessorArchitecture="x64" Version="0.99.16.0"'
        verify(identity)
        for field in ('"test"', "CN=test", "x64", "0.99.16.0"):
            with self.subTest(field=field), self.assertRaises(RuntimeError):
                verify(identity.replace(field, '"wrong"' if field.startswith('"') else "wrong"))

    def test_protect_pending_and_incompatible_packages(self):
        api = Mock()
        for field, value in (("architecture", "arm64"), ("version", "0.99.16.0"),
                             ("version", "1.0.0.0"), ("fileStatus", "PendingUpload")):
            published = deepcopy(self.published)
            published["applicationPackages"][0][field] = value
            with self.subTest(field=field, value=value), self.assertRaises(RuntimeError):
                store.publish(api, self.app, published, TAG, NAME, b"", NOTES)
        with self.assertRaises(RuntimeError):
            store.publish(api, {"pendingApplicationSubmission": {"id": "9"}}, self.published,
                          TAG, NAME, b"", NOTES)
        with self.assertRaises(RuntimeError):
            store.publish(api, self.app, self.published, "v1.0.0-beta.15",
                          "Desk2D-v1.0.0-beta.15-win-x64.msix", b"", NOTES)
        api.assert_not_called()

    @patch.object(store, "upload")
    @patch.object(store.time, "sleep")
    def test_happy_path(self, sleep, upload):
        api = Mock(side_effect=[self.draft, self.draft, {"status": "CommitStarted"}, {"status": "PreProcessing"}])
        store.publish(api, self.app, self.published, TAG, NAME, b"test", NOTES)
        upload.assert_called_once_with("test", NAME, b"test")
        self.assertEqual([call.args[:2] for call in api.call_args_list],
                         [("/submissions", "POST"), ("/submissions/2", "PUT"),
                          ("/submissions/2/commit", "POST"), ("/submissions/2/status",)])
        self.assertEqual(self.draft["notesForCertification"], "Keep this")
        self.assertEqual(self.draft["pricing"], self.published["pricing"])
        self.assertEqual([p["fileStatus"] for p in self.draft["applicationPackages"]],
                         ["PendingDelete", "PendingUpload"])
        for lang, listing in self.draft["listings"].items():
            self.assertEqual(listing["baseListing"], {"title": "Desk2D", "releaseNotes": NOTES[lang[:2]]})

    def test_invalid_upload_destination_stops_before_commit(self):
        api = Mock(side_effect=[self.draft, self.draft])
        with self.assertRaisesRegex(RuntimeError, "destination"):
            store.publish(api, self.app, self.published, TAG, NAME, b"test", NOTES)
        self.assertEqual(api.call_count, 2)

    @patch.object(store, "upload")
    def test_rejected_draft_never_uploads_or_commits(self, upload):
        rejected = dict(self.draft, statusDetails={"errors": [{"code": "InvalidParameterValue"}]})
        api = Mock(side_effect=[self.draft, rejected])
        with self.assertRaisesRegex(RuntimeError, "did not accept"):
            store.publish(api, self.app, self.published, TAG, NAME, b"test", NOTES)
        upload.assert_not_called()
        self.assertEqual(api.call_count, 2)

    @patch.object(store, "upload")
    def test_failed_commit_is_not_retried(self, upload):
        api = Mock(side_effect=[self.draft, self.draft, {"status": "CommitFailed"}])
        with self.assertRaisesRegex(RuntimeError, "existing submission"):
            store.publish(api, self.app, self.published, TAG, NAME, b"test", NOTES)
        self.assertEqual(api.call_count, 3)

    @patch.object(store.subprocess, "check_output", return_value=b'{"version":"1.0.0-beta.12"}')
    @patch.object(store, "download")
    @patch.object(store, "store_client")
    @patch.dict(os.environ, {"GITHUB_REF": "refs/heads/main", "GITHUB_EVENT_NAME": "workflow_dispatch",
                            "GITHUB_REPOSITORY": "org/repo", "MSIX_IDENTITY_NAME": "test"})
    def test_manual_run_only_reads(self, client, download, _):
        app = dict(self.app, id=store.PRODUCT, packageIdentityName="test",
                   lastPublishedApplicationSubmission={"id": "1"})
        client.return_value.side_effect = [app, self.published]
        store.main()
        client.assert_called_once_with(writable=False)
        self.assertEqual(client.return_value.call_count, 2)
        download.assert_called_once_with("v1.0.0-beta.12")

    @patch.object(store.subprocess, "check_output", return_value=b'{"version":"1.0.0-beta.16"}')
    @patch.object(store, "download")
    @patch.object(store, "store_client")
    @patch.dict(os.environ, {"GITHUB_REF": "refs/heads/main", "GITHUB_EVENT_NAME": "workflow_dispatch",
                            "GITHUB_REPOSITORY": "org/repo", "MSIX_IDENTITY_NAME": "test"})
    def test_monitor_does_not_resubmit(self, client, download, _):
        app = dict(id=store.PRODUCT, packageIdentityName="test",
                   lastPublishedApplicationSubmission={"id": "1"}, pendingApplicationSubmission={"id": "2"})
        client.return_value.side_effect = [app, self.published, {"status": "Certification"}]
        store.main()
        client.assert_called_once_with(writable=False)
        client.return_value.assert_called_with("/submissions/2/status")
        self.assertEqual(client.return_value.call_count, 3)
        download.assert_called_once_with(TAG)

    @patch.object(store.subprocess, "check_output", return_value="test")
    def test_read_only_client(self, _):
        api = store.store_client(writable=False)
        for method in ("POST", "PUT", "DELETE"):
            with self.assertRaisesRegex(RuntimeError, "read only"):
                api("/submissions", method)
