"""Keep normal-looking traffic flowing so the demo panels are never empty.

Run it 30 minutes before the demo and leave it running:  python warm_baseline.py 45
Argument: minutes to run (default 30). Stop with Ctrl-C.

It emits harmless traffic only: successful logins, the odd single failure, and a
service account reading a secret (allowed by the audit policy, ignored by the exec rule).
"""
import random
import sys
import time

from push_logs import push

USERS = ["alice", "bruno", "chloe", "dmitri", "eva"]
IPS = [f"203.0.113.{n}" for n in range(10, 31)]


def main():
    minutes = float(sys.argv[1]) if len(sys.argv) > 1 else 30
    end = time.time() + minutes * 60
    n = 0
    while time.time() < end:
        batch = [{"event": "login_success", "src_ip": random.choice(IPS), "user": random.choice(USERS), "path": "/api/login", "status": 200}
                 for _ in range(random.randint(2, 5))]
        if random.random() < 0.2:  # an occasional single failure: noise, never a pattern
            batch.append({"event": "login_failed", "src_ip": random.choice(IPS), "user": random.choice(USERS), "path": "/api/login", "status": 401})
        push("demo-auth", batch)
        if n % 6 == 0:
            push("kubernetes-audit", [{"verb": "get", "user": {"username": "system:serviceaccount:reports:reporter"},
                                       "objectRef": {"resource": "secrets", "namespace": "reports", "name": "db-credentials"},
                                       "sourceIPs": ["10.0.0.12"]}])
        n += 1
        time.sleep(5)
    print("baseline finished")


if __name__ == "__main__":
    main()
