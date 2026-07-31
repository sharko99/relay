# Releasing

Relay is published on GitHub Releases at `Sharko99/relay`. Every release
carries, per architecture (Apple Silicon and Intel):

- a signed, notarized `.dmg` (what users download to install),
- a signed `.app.tar.gz` + `.sig` (what the in-app updater downloads),
- one shared `latest.json`, the manifest the updater polls at
  `https://github.com/Sharko99/relay/releases/latest/download/latest.json`.

Publishing a release is the atomic act that makes it the update everyone
receives. `releases/latest` ignores drafts and prereleases.

## Cutting a release

1. Land everything, quality bar green (see CLAUDE.md).
2. `pnpm bump <version>` sets the version in every file that carries it and
   syncs `Cargo.lock`. `--dry-run` previews.
3. Commit, tag, push:

   ```sh
   git commit -am "chore: release v<version>"
   git tag v<version>
   git push --follow-tags
   ```

4. The `Release` workflow builds both architectures (serially, on purpose:
   parallel uploads race on `latest.json`), signs, notarizes, and attaches
   everything to a **draft** release. Takes ~30 minutes.
5. Check the draft: 2 DMGs, 2 `.app.tar.gz` + `.sig`, one `latest.json`
   listing both `darwin-aarch64` and `darwin-x86_64`. Write the release notes.
6. Publish. Installed apps pick it up on their next launch check.

Channel rule: after 1.0 ships, mark any rc as a **prerelease** when
publishing, so the updater feed keeps serving the last stable and rc testers
install by hand. Before 1.0, rc releases are published normally; everyone on
Relay is a tester.

The workflow refuses tags that do not match `tauri.conf.json`'s version, so
a forgotten `pnpm bump` fails in seconds, not after a 30-minute build.

## One-time setup (repository secrets)

| Secret | Value |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | Content of the updater private key |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Its password |
| `APPLE_CERTIFICATE` | Developer ID Application cert, `.p12`, base64 |
| `APPLE_CERTIFICATE_PASSWORD` | The `.p12` export password |
| `APPLE_SIGNING_IDENTITY` | e.g. `Developer ID Application: Name (TEAMID)` |
| `APPLE_ID` | Apple ID email for notarization |
| `APPLE_PASSWORD` | App-specific password for that Apple ID |
| `APPLE_TEAM_ID` | 10-character team ID |

The updater keypair comes from `pnpm tauri signer generate` (run in
`apps/desktop`). The public key goes into `tauri.conf.json`.

**Back up the private key and its password.** Updates are only accepted if
signed by this key; if it is lost, every installed copy stops updating and
users must reinstall by hand. Rotating it requires shipping one final release
signed with the old key.

## Local release builds

`createUpdaterArtifacts` makes `tauri build` sign the updater bundle, so a
local release build needs `TAURI_SIGNING_PRIVATE_KEY` (and the password) in
the environment. `tauri dev` is unaffected.
