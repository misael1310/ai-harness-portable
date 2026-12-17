---
name: harness-security-scan
description: Read-only security scan of recent changes against OWASP Top 10 and SECURITY_RULES.md. Does not edit files.
---

# Harness Security Scan

Execute a read-only vulnerability scan over recent changes based on `.ai/SECURITY_RULES.md` and OWASP Top 10.

## Procedure

1. Read `.ai/SECURITY_RULES.md` to load the security framework.
2. Identify recently modified files (via git status, recent commits, or staged diffs).
3. For each modified file, inspect:
   - **A01 Broken Access Control**: Missing server-side authorization guards.
   - **A02 Cryptographic Failures / Secrets**: Exposed tokens, API keys, credentials, or logging of sensitive identifiers.
   - **A03 Injection**: Unsanitized input in shell commands, queries, or DOM rendering.
   - **A05 Security Misconfiguration**: Debug flags, insecure defaults, weakened CSP/CORS headers.
   - **A07 Identification / Authentication Failures**: Insecure token or session handling.
   - **A10 SSRF**: External URLs not parsed with `new URL()` or missing protocol/host validation.
4. Produce a findings table (Severity: `low` / `medium` / `high`, OWASP Category, File:Line, Finding, Suggested Fix).
5. End with verdict: `SECURE — no findings` or `Scan found N issues — see above`.

Do not edit files during this pass. This is a read-only scan for human review.
