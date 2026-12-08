#!/usr/bin/env python3
"""Validate servers.d manifests using a deliberately small YAML subset.

Accepted syntax is ordinary block YAML for scalar mappings and a list of
server mappings. Anchors, aliases, inline comments, and multiline values are
intentionally unsupported so validation stays dependency-free.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any, Optional

ROOT = Path(__file__).resolve().parents[1]
MANIFEST_DIR = ROOT / "servers.d"
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
HOST_RE = re.compile(r"^[A-Za-z0-9.-]+$")
ASN_RE = re.compile(r"^AS[0-9]+$")
COUNTRY_RE = re.compile(r"^[A-Z]{2}$")
ROOT_KEYS = {"schema_version", "provider", "operator", "asn", "country", "nts_supported", "contact_url", "servers"}
SERVER_KEYS = {"hostname", "region"}


def scalar(text: str, path: Path, line_number: int) -> Any:
    text = text.strip()
    if not text:
        raise ValueError(f"{path}:{line_number}: empty scalar")
    if text in {"true", "false"}:
        return text == "true"
    if text in {"null", "~"}:
        return None
    if text.startswith('"'):
        try:
            return json.loads(text)
        except json.JSONDecodeError as exc:
            raise ValueError(f"{path}:{line_number}: invalid quoted scalar: {exc}") from exc
    if text.startswith("'"):
        if len(text) < 2 or not text.endswith("'"):
            raise ValueError(f"{path}:{line_number}: invalid single-quoted scalar")
        return text[1:-1].replace("''", "'")
    if re.fullmatch(r"-?[0-9]+", text):
        return int(text)
    return text


def parse_manifest(path: Path) -> dict[str, Any]:
    manifest: dict[str, Any] = {}
    current_server: Optional[dict[str, Any]] = None
    in_servers = False
    for line_number, raw_line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not raw_line.strip() or raw_line.lstrip().startswith("#"):
            continue
        if "\t" in raw_line:
            raise ValueError(f"{path}:{line_number}: tabs are not allowed for indentation")
        indent = len(raw_line) - len(raw_line.lstrip(" "))
        text = raw_line.strip()
        if indent == 0:
            if ":" not in text:
                raise ValueError(f"{path}:{line_number}: expected key: value")
            key, raw_value = text.split(":", 1)
            if not re.fullmatch(r"[a-z_]+", key):
                raise ValueError(f"{path}:{line_number}: invalid key {key!r}")
            if key == "servers":
                if raw_value.strip():
                    raise ValueError(f"{path}:{line_number}: servers must be a block list")
                manifest[key] = []
                in_servers = True
                current_server = None
            else:
                if in_servers:
                    in_servers = False
                if key in manifest:
                    raise ValueError(f"{path}:{line_number}: duplicate key {key!r}")
                manifest[key] = scalar(raw_value, path, line_number)
        elif indent == 2 and text.startswith("- ") and in_servers:
            if ":" not in text[2:]:
                raise ValueError(f"{path}:{line_number}: expected server key: value")
            key, raw_value = text[2:].split(":", 1)
            if key not in SERVER_KEYS:
                raise ValueError(f"{path}:{line_number}: unknown server key {key!r}")
            current_server = {key: scalar(raw_value, path, line_number)}
            manifest["servers"].append(current_server)
        elif indent == 4 and in_servers and current_server is not None:
            if ":" not in text:
                raise ValueError(f"{path}:{line_number}: expected server key: value")
            key, raw_value = text.split(":", 1)
            if key not in SERVER_KEYS:
                raise ValueError(f"{path}:{line_number}: unknown server key {key!r}")
            if key in current_server:
                raise ValueError(f"{path}:{line_number}: duplicate server key {key!r}")
            current_server[key] = scalar(raw_value, path, line_number)
        else:
            raise ValueError(f"{path}:{line_number}: unsupported indentation or nested YAML")
    return manifest


def validate(path: Path) -> list[str]:
    errors: list[str] = []
    if not SLUG_RE.fullmatch(path.stem):
        errors.append(f"{path}: filename must be a lowercase provider slug (for example, time-provider.yaml)")
    try:
        data = parse_manifest(path)
    except (OSError, ValueError) as exc:
        return [str(exc)]

    missing = ROOT_KEYS - data.keys()
    extra = data.keys() - ROOT_KEYS
    if missing:
        errors.append(f"{path}: missing fields: {', '.join(sorted(missing))}")
    if extra:
        errors.append(f"{path}: unsupported fields: {', '.join(sorted(extra))}")
    if data.get("schema_version") != 1:
        errors.append(f"{path}: schema_version must be 1")
    for field in ("provider", "operator"):
        if not isinstance(data.get(field), str) or not data[field].strip():
            errors.append(f"{path}: {field} must be a non-empty string")
    if data.get("asn") is not None and (not isinstance(data.get("asn"), str) or not ASN_RE.fullmatch(data["asn"])):
        errors.append(f"{path}: asn must be an AS number such as AS64500, or null")
    if not isinstance(data.get("country"), str) or not COUNTRY_RE.fullmatch(data["country"]):
        errors.append(f"{path}: country must be an uppercase ISO 3166-1 alpha-2 code")
    if not isinstance(data.get("nts_supported"), bool):
        errors.append(f"{path}: nts_supported must be true or false")
    if not isinstance(data.get("contact_url"), str) or not data["contact_url"].startswith("https://"):
        errors.append(f"{path}: contact_url must be an HTTPS URL")

    servers = data.get("servers")
    if not isinstance(servers, list) or not servers:
        errors.append(f"{path}: servers must contain at least one hostname")
        servers = []
    seen: set[str] = set()
    for index, server in enumerate(servers, start=1):
        if not isinstance(server, dict):
            errors.append(f"{path}: servers item {index} must be a mapping")
            continue
        unknown = server.keys() - SERVER_KEYS
        missing_server = {"hostname"} - server.keys()
        if unknown:
            errors.append(f"{path}: servers item {index} has unsupported fields: {', '.join(sorted(unknown))}")
        if missing_server:
            errors.append(f"{path}: servers item {index} is missing hostname")
        hostname = server.get("hostname")
        if not isinstance(hostname, str) or not hostname or len(hostname) > 253 or not HOST_RE.fullmatch(hostname):
            errors.append(f"{path}: servers item {index} has an invalid hostname")
        elif hostname.lower() in seen:
            errors.append(f"{path}: duplicate hostname {hostname}")
        else:
            seen.add(hostname.lower())
        region = server.get("region")
        if region is not None and (not isinstance(region, str) or not region.strip()):
            errors.append(f"{path}: servers item {index} region must be a non-empty string when supplied")
    return errors


def main() -> int:
    files = sorted(MANIFEST_DIR.glob("*.yaml"))
    if not files:
        print("servers.d: no YAML manifests found", file=sys.stderr)
        return 1
    all_errors: list[str] = []
    seen_hosts: set[str] = set()
    for path in files:
        errors = validate(path)
        all_errors.extend(errors)
        if errors:
            continue
        data = parse_manifest(path)
        for server in data["servers"]:
            hostname = server["hostname"].lower()
            if hostname in seen_hosts:
                all_errors.append(f"{path}: hostname {server['hostname']} is already listed by another provider")
            seen_hosts.add(hostname)
    if all_errors:
        print("\n".join(all_errors), file=sys.stderr)
        return 1
    print(f"Validated {len(files)} servers.d manifest(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
