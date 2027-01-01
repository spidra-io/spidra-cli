# Changelog

## 0.1.0

First release.

- `spidra login` signs in through the browser with a one-time code (OAuth 2.0 device authorization, RFC 8628). `--no-input` and `--complete` split it in two for agents and scripts; `--with-key` saves a key you already have.
- `spidra logout` deletes the key `spidra login` made and removes it from this computer.
- `search`, `scrape`, `batch`, `map`, `crawl`, `parse`, `templates` and `account`.
- Results on stdout, messages on stderr, `--json` for the full response, and fixed exit codes.
