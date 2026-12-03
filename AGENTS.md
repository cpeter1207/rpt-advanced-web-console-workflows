# Console workflow development rules

The console application repository owns application source and package metadata.
This repository owns reusable GitHub workflows, disposable quality images and
browser automation support. Validate changes here independently of app
branches. Keep app workflow callers thin.

Production pushes run source checks. Pull requests run source checks, tests
and native Debian 13 package verification. Keep release validation focused on
the artifacts. Never deploy tests or packages to the controller service or
alter live configuration.

Use actual Chrome, Edge and Firefox on the Linux qualification host. Safari
qualification requires Apple Safari on macOS or an Xcode iPhone simulator.
Android qualification uses the Chrome app in an Android Google Play emulator.
Record each browser's identity, version, and execution platform.

Keep private app source, fixtures and assets out of quality image layers and
private artifacts out of public distribution. Push and publish only with
authorization. Start and remove only project-owned labeled Docker containers.
