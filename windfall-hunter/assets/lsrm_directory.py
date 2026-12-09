#!/usr/bin/env python3
"""
Build a state-by-state directory of FAA Light-Sport Repairman (Maintenance) holders
from the FAA Releasable Airmen database.

Why: as of Dec 2026 nobody runs a verified, state-browsable directory of the ~1,500
maintenance-rated light-sport repairmen. The FAA publishes the raw file monthly.

How to use (on your own computer; the FAA site is blocked from the sandbox):
  1. Download https://registry.faa.gov/database/ReleasableAirmen.zip  (about 100 MB)
  2. python3 lsrm_directory.py ReleasableAirmen.zip out/
  3. Open out/index.html. Counts are printed to the terminal first.

What it does:
  - reads NONPILOT_CERT (certificates) and NONPILOT_BASIC (name, city, state) from the zip
  - keeps repairman certificates (TYPE 'R') whose rating text mentions light-sport
  - splits maintenance-rated (may work for hire) from inspection-only (own aircraft only)
  - writes lsrm_maintenance.csv, lsrm_inspection.csv, counts_by_state.csv
  - writes a static site: index.html plus one page per state, with an FAA verify link
    and a claim-your-listing mailto on every row

Notes:
  - The file carries only airmen who did not opt out of address release, so coverage
    is under 100%; say so on the page.
  - Rating strings in the file vary; the script prints every distinct repairman rating
    it sees so you can check the match words (MAINT / INSP / LIGHT / SPORT / LSA).
  - No external libraries. Python 3.8+.
"""
import csv, html, io, os, sys, zipfile
from collections import Counter, defaultdict

MATCH_LIGHT = ("LIGHT", "SPORT", "LSA")
MATCH_MAINT = ("MAINT",)
MATCH_INSP = ("INSP",)
CLAIM_EMAIL = "claim@example.com"   # change to your address before publishing

def find_member(z, name_part):
    for n in z.namelist():
        base = os.path.basename(n).upper()
        if base.startswith(name_part.upper()) and base.endswith(".CSV"):
            return n
    return None

def read_csv(z, member):
    with z.open(member) as f:
        text = io.TextIOWrapper(f, encoding="latin-1", newline="")
        reader = csv.reader(text)
        header = [h.strip().upper() for h in next(reader)]
        for row in reader:
            yield header, row

def col(header, *names):
    for i, h in enumerate(header):
        for n in names:
            if h.replace(" ", "").replace("_", "") == n.replace(" ", "").replace("_", ""):
                return i
    for i, h in enumerate(header):
        for n in names:
            if n.replace(" ", "") in h.replace(" ", ""):
                return i
    return None

def main(zip_path, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    z = zipfile.ZipFile(zip_path)
    cert_m = find_member(z, "NONPILOT_CERT")
    basic_m = find_member(z, "NONPILOT_BASIC")
    if not cert_m or not basic_m:
        sys.exit("Could not find NONPILOT_CERT / NONPILOT_BASIC csv in the zip. Members: %s" % z.namelist()[:20])

    # 1. certificates: repairman rows with light-sport ratings
    rating_seen = Counter()
    holders = {}  # unique id -> {"maint": bool, "insp": bool, "ratings": [..]}
    for header, row in read_csv(z, cert_m):
        if not hasattr(main, "_c"):
            main._c = dict(uid=col(header, "UNIQUE ID", "UNIQUEID"), typ=col(header, "TYPE"),
                           lvl=col(header, "LEVEL"), rat=[i for i, h in enumerate(header) if "RATING" in h])
        c = main._c
        if c["typ"] is None or row[c["typ"]].strip().upper() != "R":
            continue
        ratings = [row[i].strip().upper() for i in c["rat"] if i < len(row) and row[i].strip()]
        ls = [r for r in ratings if any(k in r for k in MATCH_LIGHT)]
        for r in ratings:
            rating_seen[r] += 1
        if not ls:
            continue
        uid = row[c["uid"]].strip()
        h = holders.setdefault(uid, {"maint": False, "insp": False, "ratings": set()})
        h["ratings"].update(ls)
        if any(any(k in r for k in MATCH_MAINT) for r in ls):
            h["maint"] = True
        if any(any(k in r for k in MATCH_INSP) for r in ls):
            h["insp"] = True

    print("Distinct repairman rating strings seen (top 40):")
    for r, n in rating_seen.most_common(40):
        print("  %6d  %s" % (n, r))
    print("Light-sport repairman holders found: %d (maintenance-rated %d, inspection-only %d)" % (
        len(holders), sum(1 for h in holders.values() if h["maint"]),
        sum(1 for h in holders.values() if h["insp"] and not h["maint"])))

    # 2. names and locations
    people = {}
    for header, row in read_csv(z, basic_m):
        if not hasattr(main, "_b"):
            main._b = dict(uid=col(header, "UNIQUE ID", "UNIQUEID"), first=col(header, "FIRST NAME", "FIRSTNAME"),
                           last=col(header, "LAST NAME", "LASTNAME"), city=col(header, "CITY"),
                           state=col(header, "STATE"), country=col(header, "COUNTRY"))
        b = main._b
        uid = row[b["uid"]].strip()
        if uid in holders:
            g = lambda k: (row[b[k]].strip() if b[k] is not None and b[k] < len(row) else "")
            people[uid] = dict(first=g("first"), last=g("last"), city=g("city"), state=g("state") or "??",
                               country=g("country"))

    # 3. CSV outputs
    by_state = defaultdict(lambda: [0, 0])
    rows_m, rows_i = [], []
    for uid, h in holders.items():
        p = people.get(uid, dict(first="", last="", city="", state="??", country=""))
        rec = [p["last"], p["first"], p["city"], p["state"], p["country"], "; ".join(sorted(h["ratings"]))]
        if h["maint"]:
            rows_m.append(rec); by_state[p["state"]][0] += 1
        else:
            rows_i.append(rec); by_state[p["state"]][1] += 1
    hdr = ["last_name", "first_name", "city", "state", "country", "light_sport_ratings"]
    for name, rows in (("lsrm_maintenance.csv", rows_m), ("lsrm_inspection.csv", rows_i)):
        with open(os.path.join(out_dir, name), "w", newline="") as f:
            w = csv.writer(f); w.writerow(hdr); w.writerows(sorted(rows, key=lambda r: (r[3], r[0], r[1])))
    with open(os.path.join(out_dir, "counts_by_state.csv"), "w", newline="") as f:
        w = csv.writer(f); w.writerow(["state", "maintenance_rated", "inspection_only"])
        for st in sorted(by_state):
            w.writerow([st, by_state[st][0], by_state[st][1]])
    print("Top states by maintenance-rated holders:")
    for st, (m, i) in sorted(by_state.items(), key=lambda kv: -kv[1][0])[:15]:
        print("  %s  %4d maintenance  %5d inspection-only" % (st, m, i))

    # 4. static site
    css = ("body{font:16px/1.5 system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;color:#222}"
           "table{border-collapse:collapse;width:100%}td,th{padding:.4rem .6rem;border-bottom:1px solid #ddd;text-align:left}"
           "a{color:#0a58ca}.note{background:#fff8e1;padding:.8rem 1rem;border-radius:8px;margin:1rem 0}")
    def page(title, body):
        return ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
                "<title>%s</title><style>%s</style><h1>%s</h1>%s" % (html.escape(title), css, html.escape(title), body))
    disclaimer = ("<div class=note>Built from the FAA Releasable Airmen database (public record, updated monthly). "
                  "Only airmen who did not opt out of address release appear, so this list is incomplete. "
                  "Nothing here is an FAA endorsement and nobody is vetted: verify any certificate at the "
                  "<a href='https://amsrvs.registry.faa.gov/airmeninquiry/'>FAA Airmen Inquiry</a> before hiring. "
                  "Maintenance-rated repairmen may maintain and inspect light-sport category, experimental light-sport "
                  "and (where the operating limitations allow) amateur-built aircraft of their class, for pay. "
                  "Inspection-rated holders may only inspect aircraft they own.</div>")
    states = sorted(by_state)
    links = " ".join("<a href='%s.html'>%s</a> (%d)" % (st, st, by_state[st][0]) for st in states)
    idx = disclaimer + "<p>Maintenance-rated light-sport repairmen by state:</p><p>%s</p>" % links
    idx += "<p>Are you a repairman? <a href='mailto:%s?subject=Claim my listing'>Claim your listing</a> to add contact details, aircraft types and Rotax training.</p>" % CLAIM_EMAIL
    with open(os.path.join(out_dir, "index.html"), "w") as f:
        f.write(page("Find a Light-Sport Repairman (Maintenance)", idx))
    for st in states:
        rows = sorted([r for r in rows_m if r[3] == st], key=lambda r: (r[2], r[0]))
        tbl = "<table><tr><th>Name</th><th>City</th><th>Ratings</th><th></th></tr>"
        for r in rows:
            q = "https://amsrvs.registry.faa.gov/airmeninquiry/"
            tbl += "<tr><td>%s %s</td><td>%s</td><td>%s</td><td><a href='%s'>verify</a> · <a href='mailto:%s?subject=Claim listing: %s %s %s'>claim</a></td></tr>" % (
                html.escape(r[1]), html.escape(r[0]), html.escape(r[2]), html.escape(r[5]), q, CLAIM_EMAIL,
                html.escape(r[1]), html.escape(r[0]), st)
        tbl += "</table>"
        body = disclaimer + "<p><a href='index.html'>All states</a> · %d maintenance-rated repairmen in %s</p>" % (len(rows), st) + tbl
        with open(os.path.join(out_dir, "%s.html" % st), "w") as f:
            f.write(page("Light-Sport Repairmen in %s" % st, body))
    print("Wrote %s/index.html and %d state pages." % (out_dir, len(states)))

if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: lsrm_directory.py ReleasableAirmen.zip out_dir")
    main(sys.argv[1], sys.argv[2])
