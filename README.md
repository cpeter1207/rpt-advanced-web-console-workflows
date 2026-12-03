# RPT Advanced Console workflows

This repository contains the reusable workflows and tooling for the
[RPT Advanced Console](https://github.com/cpeter1207/rpt-advanced-web-console).
The app repository calls these workflows from its thin GitHub Actions files.

## Debian package checks and release

Pushes run ESLint and verify the Fluent mapping. Pull requests also build and
test the architecture-independent package on native Debian 13 amd64 and arm64.
Each package runs an isolated nginx smoke test. The separate native Debian 13
amd64 coverage job merges counters from Node and the Chrome Playwright suite
against the same production JavaScript and JSX inventory. It requires 100%
line and branch coverage and attaches the combined and summary JSON reports
even when coverage falls short.

The release workflow requires the tagged app tree to match a merged
pull request with successful source and package checks and production coverage.
Release builds and verifies the architecture-independent Debian artifact,
checks the Station bar against the exact packaged assets in Chrome, and
attaches the package, corresponding Debian source archive, and
release-manifest.json to the same GitHub Release. The SD image workflow
uses that manifest to pin the package and source digests.

The **Publish console quality images** dispatch builds and checks package
images on native Debian 13 amd64 and arm64 and separate Linux amd64 browser
images. It records browser versions and image digests. The workflow starts
from tooling-only images and creates app checkouts and assets in test jobs.
GHCR creates new packages as private. Set each quality package's visibility
to Public if anonymous pulls are desired. Grant the app repository Actions
read access when the quality packages are private.

The Dockerfile defaults to Debian 13 slim. A local package build can reuse
a verified native Debian 13 quality base by passing its pinned image
reference as `--build-arg CONSOLE_BASE_IMAGE=<image>@<digest>`. The same
signed NodeSource installation and package dependencies apply.

## Real browser qualification

Run **Real browser qualification** from the app's default branch.
The Apple targets use a new GitHub-hosted macOS runner for each job.

| Target | Runner label | Browser and test |
| --- | --- | --- |
| Linux | ubuntu-24.04 | Chrome and Edge run the app's Playwright browser suite against its production build. Stock Firefox ESR runs the WebDriver qualification checks. Jobs pull and run one verified browser image at a time. |
| macOS | macos-26 | Safari driven by Apple's safaridriver on GitHub's Apple silicon macOS image. |
| iOS | macos-26 | Mobile Safari on an iPhone 17 simulator created and removed by this job. |
| Android | ubuntu-24.04 | Chrome in an API 35 Google Play x86_64 emulator running on the standard hosted Linux runner with KVM. |

The WebDriver checks serve the production bundle and app HAL fixture. They
check the tested revision, browser version, navigation, focus, history, and
sign-out followed by a simulated sign-in return to the requested view.
They also exercise freezing a Diagnostics meter across a snapshot refresh,
reading current levels on demand, and showing the fresh value on unfreeze.
Firefox also checks browser-to-browser receive and transmit RTP, timed
push-to-talk, microphone permission recovery, and session cleanup using the
app's synthetic radio fixture.
Older app revisions without that fixture run the navigation checks.
Real identity-provider, controller media, assistive technology, and device
gesture qualification remain open.

- Linux requires an amd64 Docker runner with sufficient free image storage.
  For a local exact-commit run, use the command below with access to the registry. For Edge or Firefox, select the matching
  target and image suffix.
- Both Apple jobs use the same native Safari WebDriver and loopback-only app
  fixture. The iOS job selects the preinstalled Xcode 26.2 and iOS 26.2
  runtime and pins WebDriver to the simulator it creates. The job records the
  browser version and the simulator runtime. Safari WebDriver also checks the
  computed role and name of the Front panel region. [Runner image inventory](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-arm64-Readme.md) · [Safari WebDriver on iOS](https://webkit.org/blog/9395/webdriver-is-coming-to-safari-in-ios-13/)
- For local Apple qualification, run `tools/run-device.sh macos /path/to/app`
  or `tools/run-device.sh ios /path/to/app` on a Mac with Safari automation
  enabled. Select Xcode with `DEVELOPER_DIR` and use `RPT_IOS_RUNTIME` to
  select a different installed runtime for the iPhone 17 if needed.
  [Enable Safari WebDriver on macOS](https://developer.apple.com/documentation/safari-developer-tools/macos-enabling-webdriver)
- The Android job verifies KVM, boots a fresh emulator using software graphics,
  and confirms the system image contains Chrome. It selects the Linux ChromeDriver
  from Google's release metadata and forwards the loopback fixture through one
  adb reverse mapping. The job records the emulator API, browser, and driver
  versions. [Hosted Linux Android acceleration](https://github.blog/changelog/2024-04-02-github-actions-hardware-accelerated-android-virtualization-now-available/) · [ChromeDriver for Android](https://developer.chrome.com/docs/chromedriver/get-started/android)

For an additional Android check, select `android` and enable
**Check native accessibility labels in Android Chrome** when running
**Real browser qualification**. On a local disposable emulator, run
`RPT_ANDROID_NATIVE_AX=1 tools/run-android.sh /path/to/app emulator-5554`.
UI Automator verifies the names and actionable state of both Diagnostics
meter controls in Chrome's native web-content hierarchy. Run spoken
TalkBack checks separately with TalkBack enabled and its speech display
option available. The accessibility checklist also calls for VoiceOver
qualification of audible announcements and focus. [Android UI Automator](https://developer.android.com/training/testing/other-components/ui-automator) · [TalkBack testing](https://developer.android.com/guide/topics/ui/accessibility/testing#optional-talkback-developer-settings) · [Apple VoiceOver automation](https://developer.apple.com/documentation/xcuiautomation/xcuivoiceoverservice)

```sh
tools/run-desktop.sh chrome /path/to/app \
  ghcr.io/cpeter1207/rpt-advanced-web-console-quality-chrome:latest
```

## License

The workflow code is licensed under the GNU General Public License version 2
or, at your option, any later version. See [COPYING](COPYING).
