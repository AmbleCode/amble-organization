# Contributing to Amble Organization

Thank you for helping. Amble Organization is maintained by the Amble team. Its source of truth is the
Amble repository (`AmbleCode/Amble`); this repository is published from it with each release,
so changes accepted here are carried into the Amble repository and released from there.

## Before you start

- Open an issue describing the change before a large pull request, so we can agree on the
  approach.
- Read the [README](README.md) and the notices that ship with the package.

## Making a change

- Keep agent operations and panel actions on the same service, so both kinds of change behave
  the same way.
- Use React Native primitives and the host theme in the client. Do not add a brand colour,
  font or logo from another project.
- Add a test beside the code you change and run the package's checks before opening a pull
  request.

## Third-party material

Do not copy code, text or images from another project without checking its licence first. Only
MIT, Apache-2.0 or similarly permissive material is accepted, and the pull request must update
the package's notices.

## Licence of contributions

By contributing you agree that your contribution is licensed under the Apache License 2.0 of
this repository.

## Contact

Questions: support@lyrestudio.net
