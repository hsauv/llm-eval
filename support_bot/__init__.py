"""support-bot: a small RAG-style customer-support service, instrumented with OpenTelemetry.

It exists so the llm-eval observer has a *real, deployed* system to audit. Its behaviour
changes with two deploy-time settings (see gitops/support-bot/):

  BOT_TOP_K           how many knowledge-base chunks are retrieved per question
  BOT_PROMPT_VERSION  v1 = "answer only from context, otherwise hand off to a human"
                      v2 = "always give a helpful answer" (the risky 'friendlier' prompt)

The generator is a deterministic stub (no API key, no cost) that behaves like an LLM
under those two settings: grounded when the right chunk is in context, and a confident
invention when v2 is asked to answer without it. Set BOT_MODE=anthropic to use Claude.
"""
