"""Partner Center for the Desk2D x64 MSIX. Never log response bodies or upload URLs."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

RESOURCE = "https://manage.devcenter.microsoft.com"
PRODUCT = "9PDX50LBDZB5"
APP = f"{RESOURCE}/v1.0/my/applications/{PRODUCT}"
FIRST_AUTOMATIC_MSIX = (0, 99, 16, 0)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def store_client(*, writable):
    token = subprocess.check_output([
        "az", "account", "get-access-token", "--resource", RESOURCE,
        "--query", "accessToken", "--output", "tsv", "--only-show-errors",
    ], text=True).strip()
    require(token, "Missing Store authorization")
    client = urllib.request.build_opener(NoRedirect)

    def api(path="", method="GET", body=None):
        require(writable or method == "GET", "Manual checks are read only")
        request = urllib.request.Request(
            APP + path, method=method, data=json.dumps(body).encode() if body is not None else None,
            headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
        with client.open(request, timeout=90) as response:
            return json.load(response)

    return api


def current(api):
    app = api()
    require(app["id"] == PRODUCT and app["packageIdentityName"] == os.environ["MSIX_IDENTITY_NAME"],
            "Unexpected Store identity")
    published = app["lastPublishedApplicationSubmission"]["id"]
    require(re.fullmatch(r"[0-9]+", published), "Invalid published submission ID")
    submission = api("/submissions/" + published)
    packages = submission["applicationPackages"]
    print("Verified Desk2D Store identity. Pending submission:", bool(app.get("pendingApplicationSubmission")))
    print("Published submission:", submission["status"], "Publish mode:", submission["targetPublishMode"])
    print("Listing languages:", ", ".join(sorted(submission["listings"])))
    for package in packages:
        print("Package:", package["architecture"], package["version"], package["fileStatus"])
    return app, submission


def msix_version(tag):
    # Mirror scripts/build-msix.ps1 for stable releases and numbered betas.
    match = re.fullmatch(r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.([1-9]\d{0,2}))?", tag, re.ASCII)
    require(match, "Unsupported release tag")
    major, minor, patch, beta = map(int, match.groups("0"))
    require(major >= 1 and max(major, minor, patch) <= 65535, "Unsupported version")
    if beta and not patch:
        if not minor:
            return (major - 1, 99, beta, 0)
        return (major, minor - 1, 9000 + beta, 0)
    return (major, minor, patch, 0)


def release_tag(event, repo, sha, version):
    run = event["workflow_run"]
    tag = run["head_branch"]
    require(run["path"] == ".github/workflows/release.yml" and run["event"] == "push"
            and run["conclusion"] == "success" and run["head_repository"]["full_name"] == repo
            and run["head_sha"] == sha, "Expected a successful release of the main commit")
    require(tag == "v" + version and msix_version(tag) >= FIRST_AUTOMATIC_MSIX,
            "Expected the current release starting with beta.16")
    return tag


def github(path):
    return json.loads(subprocess.check_output(
        ["gh", "api", "repos/" + os.environ["GITHUB_REPOSITORY"] + "/" + path]))


def verified_release(event, repo, main_sha, version):
    # A dispatch is only a wake-up signal. Read the actual run from this repository.
    run_id = event.get("client_payload", {}).get("run_id")
    require(event.get("action") == "desk2d-store-release" and type(run_id) is int and run_id > 0,
            "Expected a release run ID")
    for attempt in range(31):
        run = github(f"actions/runs/{run_id}")
        require(run["path"] == ".github/workflows/release.yml" and run["id"] == run_id,
                "Unexpected release run")
        if run["status"] == "completed":
            break
        require(attempt < 30, "Release has not finished")
        time.sleep(5)
    sha = run["head_sha"]
    tag = release_tag({"workflow_run": run}, repo, sha, version)
    if sha != main_sha:
        # Main may be exactly one child ahead of the release, when that child changes only
        # automation that runs after the build (beta.37 got a CI fix on top of its tag).
        child = github("commits/" + main_sha)
        files = child.get("files") or []
        require([p["sha"] for p in child.get("parents", [])] == [sha] and files
                and all(f["status"] in ("modified", "added") and automation_only(f["filename"]) for f in files),
                "Release must match main")
    return tag, sha


# Scripts that run only in workflows after the release build. Build and packaging scripts
# are not here: a fix to them means the released package itself needs a new release.
RELEASE_AUTOMATION = {"scripts/microsoft_store.py", "scripts/test_microsoft_store.py",
                      "scripts/store_report.py", "scripts/test_store_report.py",
                      "scripts/ci-runner-diagnostics.mjs", "scripts/ci-runner-diagnostics.test.mjs",
                      "scripts/check-ci-profiles.mjs", "scripts/check-ci-profiles.test.mjs"}


def automation_only(path):
    return path.startswith(".github/") or path in RELEASE_AUTOMATION


def verify_package(data, version):
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        require(package.namelist().count("AppxManifest.xml") == 1 and package.testzip() is None,
                "Invalid MSIX archive")
        identity = ET.fromstring(package.read("AppxManifest.xml")).find("{*}Identity")
        require(identity is not None and identity.get("Name") == os.environ["MSIX_IDENTITY_NAME"]
                and identity.get("Publisher") == os.environ["MSIX_PUBLISHER"]
                and identity.get("ProcessorArchitecture") == "x64"
                and identity.get("Version") == ".".join(map(str, version)), "Unexpected MSIX identity")


def download(tag):
    version = msix_version(tag)
    release = github("releases/tags/" + tag)
    require(release["tag_name"] == tag and not release["draft"], "Release is not published")
    assets = {item["name"]: item["digest"] for item in release["assets"]}

    def asset(name):
        data = subprocess.check_output(["gh", "release", "download", tag, "--repo",
                                        os.environ["GITHUB_REPOSITORY"], "-p", name, "-O", "-"])
        require("sha256:" + hashlib.sha256(data).hexdigest() == assets[name], "GitHub digest mismatch")
        return data

    name = f"Desk2D-{tag}-win-x64.msix"
    data = asset(name)
    sums = asset("SHA256SUMS.txt").decode("utf-8-sig").splitlines()
    require([line.split()[0] for line in sums if line.endswith("  " + name)]
            == [hashlib.sha256(data).hexdigest()], "Release checksum mismatch")
    verify_package(data, version)
    print("Verified package:", name)
    return name, data


def check_submission(submission, version=None):
    packages = submission["applicationPackages"]
    require(len(packages) == 1 and packages[0]["architecture"].lower() == "x64"
            and packages[0]["fileStatus"] == "Uploaded", "Unexpected Store package configuration")
    old = tuple(map(int, packages[0]["version"].split(".")))
    require(len(old) == 4 and (version is None or old < version), "Version already published or newer version exists")
    options = submission.get("packageDeliveryOptions") or {}
    require(submission["targetPublishMode"] == "Immediate" and not options.get("isMandatoryUpdate")
            and not options.get("isPackageRollout"), "Review Store publishing options")
    require(set(submission["listings"]) == {"da", "en", "en-us"}, "Review Store languages")
    for listing in submission["listings"].values():
        require(isinstance(listing["baseListing"], dict), "Missing base listing")
    return old


def update_draft(draft, name, notes):
    old = draft["applicationPackages"][0]
    old["fileStatus"] = "PendingDelete"
    draft["applicationPackages"].append({
        "fileName": name, "fileStatus": "PendingUpload",
        "minimumDirectXVersion": old.get("minimumDirectXVersion") or "None",
        "minimumSystemRam": old.get("minimumSystemRam") or "None",
    })
    for locale, listing in draft["listings"].items():
        listing["baseListing"]["releaseNotes"] = notes[locale.split("-")[0]]


def upload(url, name, data):
    target = urllib.parse.urlsplit(url)
    require(target.scheme == "https" and target.hostname and target.hostname.endswith(".blob.core.windows.net")
            and target.query, "Unexpected Store upload destination")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(name, data)
    request = urllib.request.Request(url, method="PUT", data=buffer.getvalue(),
                                     headers={"x-ms-blob-type": "BlockBlob", "Content-Type": "application/zip"})
    with urllib.request.build_opener(NoRedirect).open(request, timeout=180) as response:
        require(response.status == 201, "Store package upload failed")


def publish(api, app, published, tag, name, data, notes):
    version = msix_version(tag)
    require(version >= FIRST_AUTOMATIC_MSIX and name == f"Desk2D-{tag}-win-x64.msix", "Protected release")
    require(not app.get("pendingApplicationSubmission") and published["status"] == "Published",
            "Existing submission or unpublished changes. Review Partner Center.")
    previous = check_submission(published, version)
    draft = api("/submissions", "POST")
    require(re.fullmatch(r"[0-9]+", draft["id"]) and draft["id"] != published["id"]
            and draft["status"] == "PendingCommit" and check_submission(draft, version) == previous,
            "Unexpected Store draft. Inspect before retrying.")
    path = "/submissions/" + draft["id"]
    update_draft(draft, name, notes)
    saved = api(path, "PUT", draft)
    require(saved["id"] == draft["id"] and saved["status"] == "PendingCommit"
            and saved["targetPublishMode"] == "Immediate"
            and not (saved.get("statusDetails") or {}).get("errors")
            and [p["fileName"] for p in saved["applicationPackages"] if p["fileStatus"] == "PendingUpload"]
            == [name], "Store did not accept the requested package")
    upload(draft["fileUploadUrl"], name, data)
    result = api(path + "/commit", "POST")
    for _ in range(36):
        if result["status"] not in ("CommitStarted", "PendingCommit"):
            break
        time.sleep(10)
        result = api(path + "/status")
    print("Microsoft Store submission status:", result["status"])
    require(result["status"] in ("PreProcessing", "Certification", "PendingPublication", "Publishing",
                                 "Release", "Published") and not (result.get("statusDetails") or {}).get("errors"),
            "Check the existing submission in Partner Center before retrying")


def main():
    require(os.environ["GITHUB_REF"] == "refs/heads/main", "Main branch required")
    if os.environ["GITHUB_EVENT_NAME"] == "workflow_dispatch":
        api = store_client(writable=False)
        app, published = current(api)
        pending = app.get("pendingApplicationSubmission")
        if pending:
            require(re.fullmatch(r"[0-9]+", pending["id"]), "Invalid pending submission ID")
            status = api("/submissions/" + pending["id"] + "/status")
            print("Pending Store submission status:", status["status"])
        check_submission(published)
        rolling = json.loads(subprocess.check_output(["gh", "release", "download", "updater-latest",
                             "-p", "latest.json", "-O", "-", "--repo", os.environ["GITHUB_REPOSITORY"]]))
        download("v" + rolling["version"])
        print("Read-only verification complete")
        return

    require(os.environ["GITHUB_EVENT_NAME"] == "repository_dispatch", "Unsupported event")
    sha = os.environ["GITHUB_SHA"]
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    version = json.loads(Path("package.json").read_text())["version"]
    tag, release_sha = verified_release(event, os.environ["GITHUB_REPOSITORY"], sha, version)
    name, data = download(tag)
    releases = json.loads(Path("website/content/releases.json").read_text())["releases"]
    require(releases[0]["version"] == version, "Release notes version mismatch")
    notes = {
        "en": releases[0].get("storeNotesEn", f"Desk2D {version}. See https://desk2d.com/changelog/ for changes. Microsoft Store manages updates to this edition."),
        "da": releases[0].get("storeNotesDa", f"Desk2D {version}. Se ændringer på https://desk2d.com/da/changelog/. Microsoft Store håndterer opdateringer til denne udgave."),
    }
    require(all(note.strip() and len(note) <= 1500 for note in notes.values()), "Invalid Store notes")
    api = store_client(writable=True)
    app, published = current(api)
    require(github("commits/" + tag)["sha"] == release_sha
            and github("git/ref/heads/main")["object"]["sha"] == sha,
            "The release tag or main changed during verification")
    publish(api, app, published, tag, name, data, notes)


if __name__ == "__main__":
    try:
        main()
    except urllib.error.HTTPError as error:
        sys.exit(f"Store HTTP {error.code}")
    except RuntimeError as error:
        sys.exit(str(error))
    except Exception as error:
        sys.exit("Store check failed: " + type(error).__name__)
