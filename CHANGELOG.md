# Changelog

All notable changes to gluetun-webui are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.1] - 2026-12-01

### Changed

- The README documents the `ALLOWED_HOSTS` format: bare hostnames with no scheme or port, the `{"ok":false,"error":"Forbidden"}` reply a rejected host receives, and how to read the browser's `Host` header to fix it.

### Fixed

- The AirVPN Account card no longer disappears when the AirVPN status list has no matching server, for example when the server selection is a country or city name or when the status fetch fails. The card falls back to the server name, country and location reported by the session.
