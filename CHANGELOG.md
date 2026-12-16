# Step 71C.1 — 2.3.6 (reaction tracking candidate)

Scoped Monk reaction cap, explicit Ward Action/Reaction choice, GM override, sheet and HUD indicator. No universal cap or automatic damage interception. See ECO_AGE_STEP71C_REACTION_TRACKING.md.

## Step 71B.5 — System 2.3.5
- Repair the live-confirmed legacy owned Surge configuration incompatibility: active-GM idempotent migration of the five verified fields, preserving Item IDs, usage counters, Eco balances and pending bonuses. Newly owned/imported Surge powers normalized. No changes to reaction economy, art, packs or modules. Live confirmation of Ward world-time expiration and manually repaired Surge recorded; migration itself requires live verification.

## Step 71A — System 2.3.3
- Repair Precursor Staff: Ward via a GM-applied, non-stacking +4 Defense Active Effect. Self or a selected token in the user's current scene; GM adjudicates ally status. One-round removal in active scene combat; outside combat removal is manual. Existing world actors and packs are not migrated or overwritten. Mocked resource, effect, authorization and concurrency tests pass; Foundry live verification pending. Surge roll formula, next-check modifier and reaction economy remain unresolved.

## 2.2.0 — Step 67
- Six independent personal Eco pools, explicit GM allocation and compatible natural Eco consumption integration as applicable to this component. Previous 2.1.0. Live Foundry validation pending.

## 2.0.0 — Step 39
- Breaking: authenticated SocketLib-backed GM resource transactions; SocketLib is now required.

## [1.12.0] - 2026-12-13
- Improve character sheet keyboard navigation and focus visibility.
- Add a client-side inventory filter across existing grouped equipment; no item data or actor documents change.
- Improve narrow-window readability and text contrast for play, NPC, and vehicle sheets.
- Preserve original six Eco Age traits, weapon/hotbar controls, progression and resource mechanics.

## [1.11.0] - 2026-12-13
- Add read-only Advancement tab with owned abilities, requirement warnings, current traits and proficiency summary. No automatic leveling or rule changes.

## 1.10.0
- Grouped owned inventory in the actor sheet by existing document type and armor/ammunition relationships.
- Added item artwork thumbnails and equipped-mode indicators; preserved weapon, reload and hotbar controls.
- No schema migration or game mechanics changes.

## [1.9.3] - 2026-12-13
- Fix: do not intercept unsupported or inaccessible Foundry hotbar item drops; preserve normal handling by other modules.
- Added Step 20 hotbar integration regression tests. No rule, art, or item-schema changes.

## [1.9.2] - 2026-12-13
- Bind resource requests and responses to the elected GM client, reject stale replies after GM handover, and improve timeout handling.
- Add best-effort compensation on multi-document resource update failures and explicit GM reconciliation warnings.
- Preserve resource rules, public data shape, and the existing interfaces.
- Security limitation: native Foundry socket messages do not cryptographically authenticate claimed user IDs; a trusted RPC transport and live multiplayer verification remain required.

## [1.9.1] - 2026-12-13
- Route Beam Reflexor extra ricochet charge through serialized active-GM resource authority.
- Route Eco-restoring rests and limited-use resets through the same authority queue.
- No changes to attack stats, artwork, or resource amounts.

## [1.9.0] - 2026-12-13
### Added
- Active-GM serialized client resource spending for regular attacks and linked-reserve reloads.
- Explicit responses and timeout handling.
### Limitations
- Requires a connected GM, does not guarantee atomic multi-document commits, and does not secure against malicious client payloads.
- Auxiliary Beam Reflexor ricochet charge and some specialty actions still need the same centralized path.

## [1.8.3] - 2026-12-13
### Fixed
- Reject stale/unowned item executions from the hotbar.
- Reject invalid fractional, negative, or non-integer attack shot and charge configurations.
- Validate the full multi-shot resource cost before making any roll.
- Reject invalid weapon stock, capacity, and reserve quantities before reloading.
- Recheck the item before a confirmed weapon-mode change.

## [1.8.1] - 2026-12-13
### Fixed
- Block overlapping attack and reload calls for the same actor on the same Foundry client.
- Revalidate live ammo, weapon mode, and limited-use allowances after the attack dialog before spending resources.
- Preserve item IDs, action APIs, item schema, and all existing combat rules.

## [1.8.0] - 2026-12-13
### Added
- Separate “Equip hotbar” control for weapons with switchable platforms; activation uses the existing full-Action mode-switch rules.
- Native item-to-hotbar drop integration for actor-owned attacks and abilities.
- Synchronization of existing hotbar macro names, icons and commands when the underlying item changes.
### Improved
- Hotbar commands resolve the owned actor/item at click time, including token-instance UUIDs, and do not snapshot ammunition or actor resources.
- Reassignment reuses owned macros instead of generating redundant macros for the same attack.
- Full hotbar pages now show an explicit warning instead of silently failing or overwriting another slot.
### Compatibility
- New functionality is backward-compatible; no character item/actor schemas changed. No approved artwork changed.
- This package is statically checked, not verified in a live Foundry 12.331 world.

## [1.7.0] - 2026-12-13
### Added
- Record the last weapon selected through the existing use/attack workflow as the actor's `flags.eco-age.hudWeaponId` for the optional weapon indicator.
- The flag only stores an item ID, never duplicate ammunition or resource values; all existing attack behavior remains intact.

## [1.6.0] - 2026-12-13
### Added
- Linked ammunition reserve (`ammoItemId`) and a Reload control that transfers available gear quantity into weapon stock without creating ammunition.
- Combat turn stamp for full-Action weapon mode switching and preventing use in that same turn.
- Optional Beam Reflexor ricochet selection, spending an extra charge only after a confirmed targeted hit.
### Fixed
- Super Nova requires available Dark Morph charges and drains them when used, with a hard once-per-day allowance.
### Notes
- Existing campaign weapon values and compendium LevelDB records have NOT been rewritten; configure actual owned weapons and verify source rules before use.
- Switching/attack action restrictions cover mode changes, not an entire general-purpose action economy.
- This release has static validation but not a live Foundry runtime test.

## 1.5.0 - 2026-12-13
- Added actor-owned attack hotbar macros using approved item images and current item data.
- Replaced quick-access HUD with live Jak II-inspired health/Eco bars.
- Explicitly reject zero-cost stock-based weapon shots; maintain existing stock/Eco/fuel cost spending.
- No changes to item identities or approved image files.

# Changelog — Eco Age Core System

This changelog follows Keep a Changelog conventions and Semantic Versioning 2.0.0. Earlier versions are not reconstructed without source release history.

## [1.4.2] — 2026-12-13
### Added
- Project-wide compatible SemVer release policy scoped to the Eco Age core system, including cross-module coordination rules.
- This changelog to record releases going forward.
### Changed
- System manifest version from `1.4.1` to `1.4.2`.
### Compatibility
- No gameplay code, schema, templates, art, or existing document type IDs changed by this release.
- A live Foundry 12.331 installation test has not been performed.

## [1.4.1] — Existing uploaded baseline
- Version is recorded from the supplied `eco-age.zip` system manifest. Detailed release changes were not supplied.
## [1.8.2] - 2026-12-13
- Fix: keep equipped weapon HUD selection synchronized only after confirmed valid attacks or mode switches; cancelled or rejected actions no longer select a weapon.
