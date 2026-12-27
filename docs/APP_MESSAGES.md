# Messages to selected Desk2D versions

Desk2D can show a short message inside the app to users of selected versions, for example
"users of 1.0.0-beta.36 and 1.0.0-beta.37 should update". No message is active by default.

## Where messages come from

- The only source is [`website/content/app-messages.json`](../website/content/app-messages.json), versioned in Git.
- `npm run build` in `website/` validates the file and publishes the valid, unexpired messages as `messages`
  inside `/version.json`. Any mistake (unknown field, repeated id, bad version, link outside the allowlist,
  invalid date) stops the build. Messages past their last day are left out with a warning.
- The app reads the list from the update check it already makes. There is no extra request, no cookie and no
  user or device id, and nothing is sent back. "Don't show again" is stored locally as the message id only.

| Installation | How the message arrives |
|---|---|
| Browser (`desk2d.com/app/`) | Same-origin `/version.json` during the update check |
| Desktop (Windows setup/MSI, macOS, Linux) | `https://desk2d.com/version.json` during the update check |
| Portable ZIP | Through the local launcher (`/__check-update`), only when the launcher answers |
| Microsoft Store | Not at present: Store installations ask only the Microsoft Store for updates |

When update checks are **Off**, no request is made and no message is shown. Versions released before this
feature ignore the `messages` field, so a message only reaches versions that contain it: 1.0.0-beta.38 and
earlier can never receive one. Offline, nothing is fetched and nothing is shown; messages are not cached.

## Format

```json
{
  "schemaVersion": 1,
  "messages": [
    {
      "id": "beta36-37-update-2027-01",
      "target": { "versions": ["1.0.0-beta.36", "1.0.0-beta.37"] },
      "titleEn": "Please update Desk2D",
      "titleDa": "Opdatér Desk2D",
      "bodyEn": "One or two sentences.",
      "bodyDa": "En eller to sætninger.",
      "link": { "url": "https://desk2d.com/changelog/", "labelEn": "Read more", "labelDa": "Læs mere" },
      "expires": "2027-01-31"
    }
  ]
}
```

- `id`: 3-64 lowercase letters, digits or dashes. Never reuse an id: users who chose "Don't show again" for
  it would not see the new text.
- `target`: exactly one way of choosing versions:
  - `"versions": [...]` exact versions,
  - `"from"` and/or `"to"`: an inclusive SemVer interval (pre-releases compare numerically, so beta.10 comes after beta.9),
  - `"all": true` for every version.

  `"except": [...]` removes versions from any of these ("all except 1.0.0-beta.33"). A target without a
  version choice is rejected, so a mistake never becomes a message to everyone.
- `channels` (optional): limit to `web`, `desktop`, `portable` and/or `store`.
- Texts: title up to 120 and body up to 600 characters, English and Danish. Other UI languages show the English text.
- `link` (optional): https on desk2d.com, the Desk2D GitHub releases or the Desk2D Microsoft Store page.
- `expires`: the last day (the user's local date) on which the message is shown. Required.

## In the app

The message floats over the lower left corner of the drawing, just above the command line, once the drawing is
shown. It never appears over a dialog or the welcome screen, never takes focus and never moves or shrinks the
drawing. Drawing and typing commands continue as usual. **Alt+M** (shown on the card) moves the keyboard into
it. The card waits while command history or a higher-priority notice is open. One message is shown at a time, in file order. **Not now** (or Esc inside the message) hides it until the
next start. **Don't show again** saves the choice on the device. If local storage is unavailable, the
message stays hidden for the session and the command history explains that the choice could not be saved.
A later manifest without the message withdraws it. The app checks expiry at local midnight and when the
viewer returns. The website retains the message until its last day has ended in UTC−12.

## Tests

- Unit: `src/libs/core/appMessages.test.ts` (targeting, expiry, storage, both validators agree, every runtime).
- Suite 07 test 7.35 (contrast, size, focus) and Suite 08 group `app_messages` (L3 workflow) use the single
  synthetic message in `test-lab/fixtures/app-messages/test-message.json`.
