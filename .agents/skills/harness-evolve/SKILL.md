---
name: harness-evolve
description: Researches project frameworks via Context7 and proposes dynamic updates to CONVENTIONS.md and SECURITY_RULES.md. Requires human confirmation before editing.
---

# Harness Evolve

Propose dynamic enhancements to harness rules when new libraries, frameworks, or dependencies are introduced.

## Procedure

1. **Dependency Analysis**: Inspect project manifests (`package.json`, `pyproject.toml`, `Cargo.toml`, etc.) to identify active dependencies.
2. **Conventions Check**: Read `.ai/CONVENTIONS.md` and `.ai/SECURITY_RULES.md` to see what is already documented.
3. **Research via Context7**: For any newly added or uncovered framework/SDK, query Context7 documentation for official best practices, modern API patterns, and security considerations.
4. **Formulate Proposed Updates**:
   - Draft specific guidance sections for `.ai/CONVENTIONS.md` (e.g. framework-specific coding conventions).
   - Draft security rules for `.ai/SECURITY_RULES.md` if new risk surfaces exist.
5. **Human Approval Gate**: Present proposed rule additions to the human. **Do not write policy changes without explicit human confirmation.**

## Guardrails

- Never invent or hallucinate conventions. Ground every addition in authoritative Context7 documentation.
- Never overwrite core Clean Code & Engineering Standards.
