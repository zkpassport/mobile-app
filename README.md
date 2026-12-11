# ZKPassport Mobile App

## Getting Started

### Install dependencies

```bash
npm install
```

### Build the app

```bash
npx expo prebuild
npx pod-install
```

### Run the app

**iOS**

First run the following command to start the app to start the dev server.

```bash
npx expo start --clear
```

Then open Xcode with the following command.

```bash
xed ios
```

In Xcode, you can run the app by clicking the run button. Make sure to run the app on an actual device as the simulator is not supported by the app

**Alternative: Using Expo CLI directly**

Instead of using Xcode each time, you can run the app on your iPhone using:

```bash
npx expo run:ios --device
```

For a production build that doesn't require the Metro bundler running on the same network (but without console logs):

```bash
npx expo run:ios --configuration Release --device
```

**Android**

First connect your Android device to your computer.

Then run the following command to run the app on your device.

```bash
npm run android
```

## Choosing how an ID is read (document coverage table)

Adding an ID starts with the issuing country (UN member states only), with up to three
suggested at the top, each once: the time zone's country, the phone's region setting, and the
issuers of the IDs already in the app. All three are read on the phone, with no location or IP
lookup; `src/lib/timeZoneCountries.ts` is generated from the IANA time zone database by
`scripts/time-zone-countries.ts`. Then the document: the
table's documents of that country the app can read, by the table's name for them, with a way out
when the user has none of those. The table decides the path: the chip over NFC when the series
has one and our registry can verify it, the camera (below) when it has none or we can't verify
its chip, and the "does it have the chip symbol" question when the country has both kinds in
circulation and the answer changes the path (with no certificate for the country's chips, both
answers lead to the camera, so it isn't asked). A country the table doesn't know gets every kind and the chip question. When a request
is waiting, its credential policy narrows the paths, and a document the request can't use is
explained in plain words with the option to add it anyway (the request is then let go). A chip that fails to read, isn't
detected, or isn't supported offers the camera read when the policy allows it.

The table is JSON we publish (`https://cdn.zkpassport.id/coverage/latest.json`, built by
`coverage-publisher` in zkpassport-publishing from Regula's document list, the certificate
registry and our overrides). `@zkpassport/utils` bundles a copy and exposes the decision
function (`decideVerificationPaths`); `src/lib/documentCoverage.ts` loads the CDN copy once per
app start and wraps the decision with this device's schemes. A request URL may carry the answers
already (`dc`, `dd`, `dh` parameters), which skips the country step.

## IDs without a chip (Regula Document Reader)

A passport, ID card or residence permit without an NFC chip can be read from its printed MRZ
with the [Regula Document Reader SDK](https://docs.regulaforensics.com/develop/doc-reader-sdk/mobile/).
The coverage table routes a document here when it has an MRZ and no chip we can verify, as does
the "read it with the camera instead" option after a failed chip read, or after a proof failed
because we can't verify the chip's certificate (the camera read then replaces the chip ID, once
its face scan is attested). A
camera read whose template carries a chip we can verify, for its country under the waiting
request's policy, sends the user to the chip instead; the camera read is kept and offered again
if the chip read fails, or at once with "My ID has no chip" (Regula can match a chipless passport to
the chip version of its template). A card is read front then back in one camera session, held in the hand
throughout: the SDK shows the flip and our label changes. The document is saved
and listed like any other, with its printed portrait as the photo. `isChiplessPassport` (no SOD) is how the rest of the app tells
the two apart; the stored record is built by `chiplessPassportFromScan`, with a DG1 made of the
MRZ (TD3 for a passport, TD1 for a card, with a card number longer than nine characters read
from its overflow into the optional data; the two-line TD2 layout has no circuit and the scan
refuses it) and dates in MRZ form.

Such a passport verifies at Tier 2: in place of the three chip base proofs,
`Tier2BaseProofService` proves an attested ID circuit over the strict face scan attestation made
when the passport was added (the device attests the DG1 and the portrait), and outputs the same
commitment the integrity proof would, so the disclosure proofs run unchanged. Verifiers report
`tier: 2` for it. On iOS the circuit is `attested_id_ios` (App Attest), and the attestation's
certificate is valid for three days, after which the base proof needs a new face scan. On Android
it is the `attested_id_android_*` circuit for the device's key attestation chain (the Play
Integrity variant), which takes the proof date: the verifier accepts it for 30 days, and the app
proves it again after a week.

- Packages: `@regulaforensics/document-reader` (API) and `@regulaforensics/document-reader-core-fullauth`
  (the Core with visual-zone OCR and the authenticity checks). Both autolink; the Podfile sources
  and the Regula Maven repository are configured in `app.json` and committed in `ios/Podfile` /
  `android/build.gradle`.
- Patch: Regula's React Native wrapper calls `startNewPage` and `setCustomization` off the main
  thread, and both touch the scanner's views; turning a card over crashed the app on a UIKit
  thread assertion. `patches/` (applied by patch-package on install) runs both on the main queue,
  and on Android on the UI thread.
- Licence: `assets/regula/regula.license`, bundled as a Metro asset and passed to the SDK at
  start-up. Licences are bound to the bundle identifier; get a new one from
  [client.regulaforensics.com](https://client.regulaforensics.com) when it expires.
- Database: the SDK needs Regula's document database. The first scan downloads the
  "FullAuthLight" database (about 160 MB) once: every document with the authenticity checks a
  phone can run. The smaller "Full" database has no authenticity definitions, so every physical
  check reports "not done" with it. On iOS the app downloads it itself (the SDK's own
  background download runs at low priority and takes minutes) and passes the path to the SDK;
  on Android the SDK downloads it. A database limited to chosen countries and checks is a
  custom build Regula prepares on request.
- Scenario and checks: the scan uses `FullAuth` when the licence allows it, else `FullProcess`;
  the available list is logged at start-up. A document is only accepted when the SDK read the
  MRZ and it passed its check digits, no stored field's printed value read with confidence
  differs from the MRZ, and the printed name, date of birth and (on a passport) number were read
  and found equal to it; other printed values may come out blank or garbled (below 95%
  confidence, or with a "?"), as OCR often leaves one, and a binding one unread asks for another
  read, naming it. Expiry is judged from the MRZ date, as a misread printed date made a valid
  passport expired, the document type was recognised, the image quality passed, and with `FullAuth` the
  page proved physical: the screen and photocopy checks passed, no security element the
  template defines (holograms, OVI, image patterns, photo embedding) failed outright, and where
  the template has tilt checks at least one of them passed. On a card the screen and photocopy
  checks must pass on the side with the portrait, the one the face is matched against: the SDK
  does not always run them on the back. The back is tied to the front instead: the SDK must have
  compared the MRZ's date of birth and a name field with the printed front and found them equal.
  A card must also pass a check its template defines (an image pattern, a hologram, OVI, MLI or
  Dynaprint): Regula has templates for cards that define none, and a card that only passed the
  checks any page gets (screen, photocopy, geometry, patched areas) is refused. Which templates
  define them can't be read from the database list (its auth streams are image references only),
  so the scan's own result decides. A rejection shows the side that failed. The verdict is read element by
  element rather than from the SDK's overall status, because each tilt check finishes on its
  own clock and a slow tilt leaves some of them "finished by timeout"; one that passed vouches
  for those, while a tilt that produced none asks for another go. Image quality is
  strict and includes the occlusion check, so a finger or a label pasted over the page is
  refused, and the neural-network document liveness check (`checkDocLivenessNN`, a custom
  parameter Regula support named, not in the public API) looks for patched areas;
  when only that check fails (it reads a page banded by flickering LED light as re-captured) the
  rejection asks for other light rather than doubting the document. Regula's capture process
  integrity check runs too: a jailbroken phone, a virtual camera or an emulator refuses the
  scan. Checks the mobile SDK cannot run (extended MRZ and OCR, UV and IR, portrait comparison)
  stay off. An occlusion larger than 2% of the page fails the check: the tilt checks need the document in
  the hand, a fingertip on its edge is under that, a label over a printed field is more, and
  the patched-area check catches smaller ones; a glare is left to the scenario's own verdict,
  as a reflection off the laminate is normal for a genuine passport, and a tilt of up to 15
  degrees is allowed where Regula's default refused a page held at 7. The tilt checks (OVI,
  hologram, MLI, Dynaprint, geometry) get 25 s once they start; one that runs out of time is
  reported as a retry, not as a failed document.
  Development builds keep the last scan's parameters and raw result in the app's caches and
  send the Core's log to the device console. Without
  `FullAuth` nothing physical was checked, so the document is refused unless developer mode is
  on. Every rejection logs each verdict. The stored record is built from the MRZ alone.
- Camera screen: the SDK's own, opened as soon as the camera read is chosen (there is no
  instructions page: the camera screen carries them). The SDK's frame is the whole preview (the
  tilt checks need the background around the document), so its border is hidden and our overlay
  fills it: the surround dimmed like the SDK's mask, a centred cut-out in the document's shape
  with gold corners, a faint drawing of the side to show, to its ICAO 9303 layout in millimetres (the photo in its
  zone, the MRZ as specimen characters at their true pitch and lines; a card's front, then its back, with the
  thumb holding it by the edge; the passport's photo page). Above the cut-out, our labels: the
  step ("Step 1 of 2 · Front"), a title and a hint. During the tilt checks the hint counts the
  time down, the title asks for a slower tilt after 10 s (the SDK reports no tilt speed, only that
  the checks started) and then says the checks are finishing, with our tilt icon under the
  cut-out in place of the SDK's animation, which sat over the document. The SDK's own messages
  (hold still, closer, glare) show under the cut-out outside the tilt, the ones that contradicted
  ours rewritten ("Remove fingers from the document" became "Keep your fingers on the edge").
  Positions are the SDK's vertical multipliers (`GUIDE_POSITION`), matched to the cut-out the
  overlay draws; the drawings and those proportions come from `scripts/scan-guides.mjs`. The scanner only finishes on a frame that
  passes the resolution, focus, perspective, bounds and occlusion checks, so a page it can't
  read cleanly ends in a timeout (90 s per side) with a generic message rather than a named
  reason. The SDK's own recognition timeouts are off (one ended a
  scan after 9 s on the facing page of an open passport); ours governs, and a scan that ends with
  nothing recognised says the document wasn't found rather than listing the checks it failed.
  Every way a scan ends settles it: the SDK doesn't always report after it is stopped, so
  a stop (the timeout, the screen going away, the app going to the background) settles the scan
  itself 3 s later, and a tilt that runs 10 s past its own timeout is stopped and reported as
  one that did not finish. A reload leaves the native camera screen open, torch on; the app
  closes it at start. A rejection shows the captured page with the glare and covered areas the checks
  marked, read from the raw result.
- Face match: straight after the scan (its intro shows an "ID read" check above its title in
  place of a confirmation page), the same liveness + face match step as for chip passports runs
  against the printed portrait, and App Attest attests the match. It is required: there is no
  skip, the ID is saved only once the match is attested, and leaving the step drops the read. The attested digest is
  `sha256(DG1 padded to 95 ‖ sha256(portrait))` where a chip passport's attestation carries the
  DG2 hash; the attested_id circuit recomputes it, which is what binds the MRZ to the device.
- Local circuits: Developer options has a "Local circuits URL" field. With it set, every registry
  client fetches the circuit manifest and the circuits from that server (`npm run serve-circuits`
  in the circuits repo) while certificates stay on the real registry. The verifier must point at
  the same server (`circuitsUrl` in the SDK's `VerificationConfig`).

## EAS

### Cloud Builds

**Internal Testing**

```bash
npm run eas-cloud-build:internal
```

Triggers an EAS cloud build and submits to:

- **iOS**: TestFlight internal testers group
- **Android**: Play Store internal testing track

**Production**

```bash
npm run eas-cloud-build:production
```

Triggers an EAS cloud build and submits to:

- **iOS**: TestFlight internal testers group (requires manual submission to App Store)
- **Android**: Play Store public release (automatic)

> **Note**: For iOS, both scripts currently behave the same (i.e. submitting to the internal testers group). Manual submission is required for a public release to the App Store.
