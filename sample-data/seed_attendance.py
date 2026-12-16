#!/usr/bin/env python3
"""Adds sample check-in/check-out history for the sample people (emails ending @sample.amdg.test).

The server stamps every check-in with the real clock, so history cannot be created through its API.
This writes backdated sessions straight into the SQLite file instead. It is deterministic and safe to
run twice: days that already have sessions are skipped.

    python3 seed_attendance.py /path/to/amdg.db [YYYY-MM-DD start date]
"""
import random
import sqlite3
import sys
from datetime import date, datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
DB = sys.argv[1]
START = date.fromisoformat(sys.argv[2]) if len(sys.argv) > 2 else date(2026, 10, 1)


def utc(day: date, hhmm: tuple, jitter_min: int, rng: random.Random) -> str:
    """A local (IST) time on `day`, moved by up to +/- jitter_min minutes, stored the way the server does (UTC, Z)."""
    minutes = hhmm[0] * 60 + hhmm[1] + rng.randint(-jitter_min, jitter_min)
    local = datetime(day.year, day.month, day.day, tzinfo=IST) + timedelta(minutes=minutes, seconds=rng.randint(0, 59))
    return local.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def main() -> None:
    conn = sqlite3.connect(DB)
    conn.execute("PRAGMA busy_timeout=5000")
    people = conn.execute(
        "SELECT id, position, join_date FROM staff WHERE email LIKE '%@sample.amdg.test' ORDER BY id"
    ).fetchall()
    if not people:
        sys.exit("No sample people found. Run seed-sample-data.ps1 first.")

    yesterday = (datetime.now(timezone.utc).astimezone(IST) - timedelta(days=1)).date()
    sessions = 0
    missing_done = False

    with conn:
        for index, (staff_id, position, join_date) in enumerate(people):
            rng = random.Random(f"amdg-sample-{staff_id}")
            intern = position == "Internship"
            day = START
            while day <= yesterday:
                current, day = day, day + timedelta(days=1)
                if current.weekday() >= 5 or current.isoformat() < join_date:
                    continue
                if rng.random() < 0.08:  # a day off
                    continue
                if conn.execute(
                    "SELECT 1 FROM attendance_sessions WHERE staff_id = ? AND date = ?", (staff_id, current.isoformat())
                ).fetchone():
                    continue

                if intern:
                    spans = [((10, 0), (15, 30))]
                elif rng.random() < 0.25:  # out for lunch and back
                    spans = [((9, 0), (13, 0)), ((13, 45), (17, 45))]
                else:
                    spans = [((9, 0), (17, 30))]

                for n, (start, end) in enumerate(spans):
                    login = utc(current, start, 25, rng)
                    logout = utc(current, end, 35, rng)
                    # One past day with a forgotten check-out, so the "missing check-out" case is visible.
                    forgot = (
                        index == 3
                        and not missing_done
                        and n == len(spans) - 1
                        and (yesterday - current).days in range(10, 14)
                        and current.weekday() < 5
                    )
                    if forgot:
                        logout = ""
                        missing_done = True
                    cur = conn.execute(
                        "INSERT INTO attendance_sessions (staff_id, date, login_at, logout_at, login_photo_id, logout_photo_id)"
                        " VALUES (?, ?, ?, ?, '', '')",
                        (staff_id, current.isoformat(), login, logout),
                    )
                    sid = cur.lastrowid
                    audit = [("login", login)] + ([("logout", logout)] if logout else [])
                    for action, at in audit:
                        conn.execute(
                            "INSERT INTO attendance_audit (session_id, staff_id, action, at, actor, reason, before, after)"
                            " VALUES (?, ?, ?, ?, 'sample-data', 'Sample data', '', '')",
                            (sid, staff_id, action, at),
                        )
                    sessions += 1
    print(f"Added {sessions} sample sessions for {len(people)} people from {START} to {yesterday}.")


main()
