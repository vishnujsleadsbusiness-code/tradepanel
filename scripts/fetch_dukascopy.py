"""Download 1-minute candles (bid) from Dukascopy's public datafeed into data/m1/, for long backtests.

Yahoo keeps only ~30 days of 1-minute and ~60 days of 5-minute candles, so the backtest reads this
local store for anything older. Resumable: days already on disk are skipped. Stdlib only.

  py -V:Astral/CPython3.14.8 scripts/fetch_dukascopy.py --days 366
  py -V:Astral/CPython3.14.8 scripts/fetch_dukascopy.py --symbols XAUUSD --days 30

Output: data/m1/<SYMBOL>/<YYYY-MM-DD>.json = {"t0": day start (unix, UTC), "scale": price scale,
"b": [[minute of day, open, high, low, close], ...]} with integer prices (price * scale).
"""
import argparse
import datetime as dt
import http.client
import json
import lzma
import os
import socket
import struct
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

# The feed is slow to connect (IPv6 attempts time out, then a slow handshake) but quick once connected,
# so: IPv4 only, and one kept-alive connection per worker thread.
_getaddrinfo = socket.getaddrinfo
socket.getaddrinfo = lambda host, port, family=0, *a, **k: _getaddrinfo(host, port, socket.AF_INET, *a, **k)
_local = threading.local()

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "m1")
HOST = "datafeed.dukascopy.com"
PATH = "/datafeed/{sym}/{y:04d}/{m:02d}/{d:02d}/BID_candles_min_1.bi5"  # month is 0-based
SCALE = {"XAUUSD": 1000}  # everything else here is FX at 1e5
UA = "Mozilla/5.0"


def _conn(reset: bool = False) -> http.client.HTTPSConnection:
    c = getattr(_local, "conn", None)
    if reset and c is not None:
        c.close()
        c = None
    if c is None:
        c = _local.conn = http.client.HTTPSConnection(HOST, timeout=45)
    return c


def fetch(sym: str, day: dt.date, tries: int = 8) -> bytes | None:
    path = PATH.format(sym=sym, y=day.year, m=day.month - 1, d=day.day)
    wait = 2.0
    reset = False
    for _ in range(tries):
        try:
            c = _conn(reset)
            c.request("GET", path, headers={"User-Agent": UA})
            r = c.getresponse()
            body = r.read()
            if r.status == 200:
                return body
            if r.status == 404:
                return b""  # no file for this day (holiday)
            reset = False  # 503 rate limit: same connection, wait a little
        except Exception:
            reset = True  # broken / timed-out connection: open a new one
        time.sleep(wait)
        wait = min(wait * 2, 60)
    return None


def decode(raw: bytes, sym: str, day: dt.date) -> dict:
    t0 = int(dt.datetime(day.year, day.month, day.day, tzinfo=dt.timezone.utc).timestamp())
    bars = []
    if raw:
        data = lzma.decompress(raw)
        for off in range(0, len(data) - len(data) % 24, 24):
            sec, o, c, lo, hi, vol = struct.unpack(">5if", data[off : off + 24])
            if vol <= 0 and o == c == lo == hi:
                continue  # flat filler minute with no ticks
            bars.append([sec // 60, o, hi, lo, c])
    return {"t0": t0, "scale": SCALE.get(sym, 100000), "b": bars}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols", default="XAUUSD,GBPUSD,EURUSD")
    ap.add_argument("--days", type=int, default=366, help="how many days back from yesterday")
    ap.add_argument("--workers", type=int, default=2)
    a = ap.parse_args()
    end = dt.datetime.now(dt.timezone.utc).date() - dt.timedelta(days=1)
    days = [end - dt.timedelta(days=k) for k in range(a.days)]
    days = [d for d in days if d.weekday() != 5]  # no Saturday trading
    jobs = []
    for sym in a.symbols.split(","):
        os.makedirs(os.path.join(ROOT, sym), exist_ok=True)
        for d in days:
            path = os.path.join(ROOT, sym, f"{d.isoformat()}.json")
            if not os.path.exists(path):
                jobs.append((sym, d, path))
    print(f"{len(jobs)} day files to fetch", flush=True)
    done = failed = 0

    def work(job):
        sym, d, path = job
        raw = fetch(sym, d)
        if raw is None:
            return job, False
        out = decode(raw, sym, d)
        tmp = path + ".tmp"
        with open(tmp, "w") as f:
            json.dump(out, f, separators=(",", ":"))
        os.replace(tmp, path)
        return job, True

    with ThreadPoolExecutor(max_workers=a.workers) as ex:
        for fut in as_completed([ex.submit(work, j) for j in jobs]):
            (sym, d, _), ok = fut.result()
            done += ok
            failed += not ok
            if not ok:
                print(f"FAILED {sym} {d}", flush=True)
            if (done + failed) % 25 == 0:
                print(f"{done + failed}/{len(jobs)} ({failed} failed)", flush=True)
    print(f"finished: {done} saved, {failed} failed (run again to retry the failed days)", flush=True)
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
