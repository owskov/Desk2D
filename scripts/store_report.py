"""Read a fixed Store aggregate. Only encrypted totals may enter public logs."""
import base64
import datetime as dt
import json
import os
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request

RESOURCE = "https://manage.devcenter.microsoft.com"
PRODUCT = "9PDX50LBDZB5"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def aggregate(get, today):
    start = (today - dt.timedelta(days=28)).isoformat()
    end = (today - dt.timedelta(days=1)).isoformat()
    total = 0
    for offset in range(0, 100000, 10000):
        page = get(dict(applicationId=PRODUCT, startDate=start, endDate=end,
                        aggregationLevel="day", top=10000, skip=offset))
        rows = page.get("Value", page.get("value"))
        if not isinstance(rows, list) or not rows:
            raise ValueError("No complete reporting period")
        for row in rows:
            n = row["acquisitionQuantity"]
            if (row["applicationId"] != PRODUCT or type(n) is not int or n < 0
                    or not start <= row["date"][:10] <= end):
                raise ValueError("Unexpected acquisition record")
            total += n
        if not (page.get("@nextLink") or page.get("NextLink")):
            if int(page.get("TotalCount", offset + len(rows))) != offset + len(rows):
                raise ValueError("Incomplete report")
            return dict(start=start, end=end, acquisitions=total)
        if len(rows) != 10000:
            raise ValueError("Incomplete page")
    raise ValueError("Report limit reached")


def encrypt(summary, recipient):
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "recipient.der")
        with open(path, "wb") as target:
            target.write(base64.b64decode(recipient, validate=True))
        data = subprocess.check_output([
            "openssl", "pkeyutl", "-encrypt", "-pubin", "-inkey", path,
            "-keyform", "DER", "-pkeyopt", "rsa_padding_mode:oaep",
            "-pkeyopt", "rsa_oaep_md:sha256",
        ], input=json.dumps(summary).encode())
    return base64.b64encode(data).decode("ascii")


def main():
    token = subprocess.check_output([
        "az", "account", "get-access-token", "--resource", RESOURCE,
        "--query", "accessToken", "--output", "tsv", "--only-show-errors",
    ], text=True).strip()
    client = urllib.request.build_opener(NoRedirect)

    def get(query):
        url = RESOURCE + "/v1.0/my/analytics/appacquisitions?" + urllib.parse.urlencode(query)
        request = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
        with client.open(request, timeout=45) as response:
            return json.load(response)

    summary = aggregate(get, dt.datetime.now(dt.timezone.utc).date())
    print("Encrypted report", encrypt(summary, os.environ["REPORT_RECIPIENT"]))


if __name__ == "__main__":
    try:
        main()
    except urllib.error.HTTPError as error:
        raise SystemExit(f"Store HTTP {error.code}") from None
    except Exception as error:
        raise SystemExit(f"Report unavailable ({type(error).__name__})") from None
