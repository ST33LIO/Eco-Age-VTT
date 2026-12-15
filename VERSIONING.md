# Eco Age Core System — Versioning policy

This Foundry VTT game system follows Semantic Versioning 2.0.0 (https://semver.org/).

## Independent versions

`eco-age` is the game system and has its own `MAJOR.MINOR.PATCH` release stream. Each companion module has a separate release stream and CHANGELOG. Foundry core compatibility (`compatibility.minimum`, `verified`, `maximum`) is **not** the Eco Age package version. Do not synchronize versions by force.

## Public compatibility contract (1.x)

For the core system, the supported public contract includes:
- the system ID `eco-age`, document type identifiers, actor/item data schemas and persisted field paths;
- documented flags, macros, public functions and hooks used by modules;
- references to templates or asset paths that third-party content relies on;
- import/export formats; and inter-package integration behavior.

**PATCH**: compatible bug fixes, metadata, documentation, or visual corrections that do not break these contracts.
**MINOR**: backward-compatible additions, such as optional actor fields, APIs, tools, or UI features, without breaking existing content.
**MAJOR**: incompatible changes such as renaming/removing saved fields, changing IDs, required data migrations, or breaking public integration points. When feasible, keep compatibility aliases and migration paths to avoid major breaks.

Prereleases use forms such as `1.5.0-beta.1`; build metadata such as `1.4.2+build.1` does not change SemVer precedence. Versions should not be reused after publication.

## Coordinating modules

Track each separately via its manifest `version` and `CHANGELOG.md`. Specify the *actual* minimum required version of the Eco Age core system in module dependencies where Foundry supports that schema; do not assume modules share version numbers. Test dependent modules and existing worlds before tagging a release. A system breaking change may require updates in dependent modules, but those modules receive their own appropriate version increments.

## Release procedure

1. Audit each package's public contract and its current version.
2. Classify changes by the most severe compatibility impact.
3. Update the relevant manifest, changelog, and migration notes.
4. Verify manifest IDs, JSON syntax, internal paths, content hashes, and ZIP layout.
5. Install in a test Foundry 12.331 world and test actor/item persistence, scripts, modules, and migration paths.
6. Publish an immutable release artifact and tag matching its declared version.
