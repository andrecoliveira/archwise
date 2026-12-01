---
'@archwise/domain': patch
'@archwise/application': patch
'@archwise/storage': patch
'@archwise/server': patch
'@archwise/web': patch
---

A Sandbox based on an older revision can now be **rebased onto the current graph**. Steps that still apply are kept, and each one that no longer does is listed with why, for you to keep as a question note, accept the new reality, or discard; nothing is decided for you. Exports are marked as a proposal, name their base revision and carry a sha256 checksum: a file changed after export is refused, and re-exporting gives the same bytes. In Sandbox, a band over the canvas says "Sandbox proposal · based on revision …", so screenshots keep that context.
