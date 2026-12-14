"""Push synthetic JSON log lines to Grafana Cloud Loki. Standard library only.

Reads LOKI_URL, LOKI_USER and LOKI_TOKEN from the environment. Never prints them.
All IPs used by the demo scripts come from 203.0.113.0/24 (documentation range).
"""
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request


def _auth():
    try:
        user, token = os.environ["LOKI_USER"], os.environ["LOKI_TOKEN"]
    except KeyError as e:
        sys.exit(f"missing environment variable {e.args[0]} (set it in your own shell)")
    return base64.b64encode(f"{user}:{token}".encode()).decode()


def push(job, events, env="demo"):
    """Send a list of dicts as JSON log lines under one stream."""
    url = os.environ.get("LOKI_URL") or sys.exit("missing environment variable LOKI_URL")
    now = time.time_ns()
    values = [[str(now + i), json.dumps(e)] for i, e in enumerate(events)]
    body = json.dumps({"streams": [{"stream": {"job": job, "env": env}, "values": values}]}).encode()
    req = urllib.request.Request(url, body, {"Content-Type": "application/json", "Authorization": "Basic " + _auth()})
    try:
        urllib.request.urlopen(req, timeout=15).read()
    except urllib.error.HTTPError as e:
        sys.exit(f"Loki rejected the push: HTTP {e.code} {e.reason} (check LOKI_URL and token scope logs:write)")
    except urllib.error.URLError as e:
        sys.exit(f"could not reach Loki: {e.reason}")
