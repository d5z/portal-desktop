"""Unpack the hash-verified, relocatable wheel set without generating absolute launchers."""
import csv
import sys
import sysconfig
import zipfile
from pathlib import Path

site = Path(sysconfig.get_path("purelib"))
for wheel in sys.argv[1:]:
    with zipfile.ZipFile(wheel) as archive:
        # Keep numpy.testing and pandas.testing, but omit their development suites.
        def include(name):
            parts = name.split("/")
            return parts[0] not in ("numpy", "pandas") or "tests" not in parts

        archive.extractall(site, (name for name in archive.namelist() if include(name)))
        record = site / next(name for name in archive.namelist() if name.endswith(".dist-info/RECORD"))
        with record.open(encoding="utf-8", newline="") as stream:
            rows = [row for row in csv.reader(stream) if include(row[0])]
        with record.open("w", encoding="utf-8", newline="") as stream:
            csv.writer(stream).writerows(rows)
