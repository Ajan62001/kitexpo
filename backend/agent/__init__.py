"""Kit Explorer agent package.

Single agent kernel routed to from multiple frontend surfaces:
- Global AI panel
- Cmd+K palette
- (later) Inline coach banners
- (later) Run-doctor panel

Architecture: rule extractor first → model router → Ollama (fast or heavy) → action validator.
See AGENT_DESIGN.md for the full design.
"""
