"""Partner Center for the Desk2D x64 MSIX. Never log response bodies or upload URLs."""
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

RESOURCE = "https://manage.devcenter.microsoft.com"
PRODUCT = "9PDX50LBDZB5"
APP = f"{RESOURCE}/v1.0/my/applications/{PRODUCT}"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def store_client():
    token = subprocess.check_output([
        "az", "account", "get-access-token", "--resource", RESOURCE,
        "--query", "accessToken", "--output", "tsv", "--only-show-errors",
    ], text=True).strip()
    require(token, "Missing Store authorization")
    client = urllib.request.build_opener(NoRedirect)

    def api(path=""):
        request = urllib.request.Request(APP + path, headers={"Authorization": "Bearer " + token})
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


if __name__ == "__main__":
    try:
        current(store_client())
    except urllib.error.HTTPError as error:
        sys.exit(f"Store HTTP {error.code}")
    except RuntimeError as error:
        sys.exit(str(error))
    except Exception as error:
        sys.exit("Store check failed: " + type(error).__name__)
