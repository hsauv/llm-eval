"""Observable, continuous LLM evaluation pipeline (POC).

Observe → score → export → (Grafana) visualize → detect drift. Mirrors the
Compliance-as-a-Service observer model: it scores a model's behaviour over time
rather than gating it inline.
"""
