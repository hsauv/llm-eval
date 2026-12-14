"""Scenario 1: 15 failed logins from one IP, then a success from the same IP."""
import time

from push_logs import push

ATTACKER = "203.0.113.45"

push("demo-auth", [
    {"event": "login_success", "src_ip": "203.0.113.10", "user": "alice"},
    {"event": "login_success", "src_ip": "203.0.113.11", "user": "bruno"},
    {"event": "login_failed", "src_ip": "203.0.113.12", "user": "chloe"},
])

for i in range(15):
    push("demo-auth", [{"event": "login_failed", "src_ip": ATTACKER,
                        "user": f"user{i % 4}", "path": "/api/login", "status": 401}])
    print(f"failed login {i + 1}/15")
    time.sleep(2)

push("demo-auth", [{"event": "login_success", "src_ip": ATTACKER,
                    "user": "user2", "path": "/api/login", "status": 200}])
print("success pushed: rule B should follow within about two evaluation cycles")
