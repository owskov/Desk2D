import datetime as dt
import unittest

from store_report import PRODUCT, aggregate


class ReportTest(unittest.TestCase):
    def test_period_and_total(self):
        def read(params):
            self.assertEqual(params["applicationId"], PRODUCT)
            self.assertEqual(params["startDate"], "2025-12-05")
            self.assertEqual(params["endDate"], "2026-01-01")
            return {"Value": [dict(applicationId=PRODUCT, date="2025-12-15",
                                   acquisitionQuantity=n) for n in (5, 6)], "TotalCount": 2}

        self.assertEqual(aggregate(read, dt.date(2026, 1, 2))["acquisitions"], 11)

    def test_invalid_or_partial(self):
        row = dict(applicationId=PRODUCT, date="2026-01-01", acquisitionQuantity=2)
        for page in [{"Value": []}, {"Value": [row], "TotalCount": 2},
                     {"Value": [row], "@nextLink": "https://example.invalid"},
                     {"Value": [dict(row, applicationId="other")]},
                     {"Value": [dict(row, acquisitionQuantity=-1)]},
                     {"Value": [dict(row, date="2026-01-02")]}]:
            with self.assertRaises(ValueError):
                aggregate(lambda params: page, dt.date(2026, 1, 2))
