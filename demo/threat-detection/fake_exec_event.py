"""Scenario 2 fallback: one fabricated audit event with the field names the exec rule reads."""
from push_logs import push

push("kubernetes-audit", [{
    "verb": "create",
    "user": {"username": "demo-dev@example.com"},
    "objectRef": {"resource": "pods", "subresource": "exec", "namespace": "reports", "name": "reports-api-0"},
    "sourceIPs": ["203.0.113.77"],
}])
print("exec event pushed: the rule should fire within about two evaluation cycles")
