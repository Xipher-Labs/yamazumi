# Security policy

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability reporting on this
repository (Security → Report a vulnerability). We aim to acknowledge reports within three
business days and to agree on a fix and disclosure date with you.

## Scope

In scope:
- the hub (`hub serve`): authentication, member isolation, request handling;
- the push agent: what leaves a machine;
- collectors: what is read from local agent data and what is stored;
- the web reports served by the CLI and the hub.

Design commitments you can hold us to:
- Push payloads carry usage metadata only: no prompts, code or tool output.
- Member tokens are stored as SHA-256 hashes and compared in constant time. One member
  cannot overwrite another member's records.
- The local UI binds to loopback only. Team reports on the hub require a member token.

## Supported versions

Only the latest release and the `main` branch receive fixes before 1.0.
