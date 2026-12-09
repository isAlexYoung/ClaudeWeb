#!/usr/bin/env python3
"""Prepare Linux locale settings and native Firefox AutoConfig from an IP lookup."""

import argparse
import base64
import json
import math
import pathlib
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


VENDOR = "webgl.override-unmasked-vendor"
RENDERER = "webgl.override-unmasked-renderer"


def languages(raw, country, supported):
    """Pick the first country language that has a UTF-8 locale on this system."""
    for tag in raw.split(","):
        tag = tag.strip()
        if not re.fullmatch(r"[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*", tag):
            continue
        language, _, suffix = tag.partition("-")
        region = suffix.upper() if re.fullmatch(r"[A-Za-z]{2}", suffix) else country
        candidates = [f"{language}_{region}.UTF-8", f"{language}_{country}.UTF-8"]
        candidates.extend(sorted(item for item in supported if item.startswith(f"{language}_")))
        for locale in candidates:
            if locale in supported:
                return locale, locale.split("@")[0].removesuffix(".UTF-8").replace("_", "-")
    raise ValueError("no supported UTF-8 locale matches the IP lookup's languages")


def geojs_lookup(lookup):
    from babel.languages import get_territory_language_info

    country = lookup.get("country_code") if isinstance(lookup, dict) else None
    if not isinstance(country, str) or not re.fullmatch(r"[A-Z]{2}", country):
        raise ValueError("the backup IP lookup did not return a country")
    territory_languages = get_territory_language_info(country)
    ordered = sorted(territory_languages, key=lambda code: (
        territory_languages[code].get("official_status") == "official",
        territory_languages[code].get("population_percent", 0),
    ), reverse=True)
    return {
        **lookup,
        "languages": ",".join(code.replace("_", "-") for code in ordered),
        "latitude": float(lookup["latitude"]),
        "longitude": float(lookup["longitude"]),
    }


def prepare(lookup, supported, previous, vendor, renderer, defaults):
    if not isinstance(lookup, dict) or lookup.get("error"):
        raise ValueError("the IP lookup did not return a location")
    timezone = lookup.get("timezone")
    if not isinstance(timezone, str) or not re.fullmatch(r"[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+)*", timezone):
        raise ValueError("the IP lookup did not return a valid time zone")
    try:
        ZoneInfo(timezone)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError("the IP lookup's time zone is unavailable on this system") from None
    country = lookup.get("country_code")
    raw_languages = lookup.get("languages")
    if not isinstance(country, str) or not re.fullmatch(r"[A-Z]{2}", country) or not isinstance(raw_languages, str):
        raise ValueError("the IP lookup did not return a country and languages")
    locale, browser_language = languages(raw_languages, country, supported)
    coordinates = {}
    for field, name, limit in (("latitude", "lat", 90), ("longitude", "lng", 180)):
        value = lookup.get(field)
        if type(value) not in (int, float) or not -limit <= value <= limit or not math.isfinite(value):
            raise ValueError(f"the IP lookup did not return a valid {field}")
        coordinates[name] = value

    # Firefox expects the location-service format. This is an approximate IP
    # location with a coarse reported accuracy, and still needs site permission.
    location = json.dumps({"location": coordinates, "accuracy": 100_000}, separators=(",", ":"))
    location_url = "data:application/json;base64," + base64.b64encode(location.encode()).decode()
    prefs = {
        **defaults["preferences"],
        "intl.accept_languages": browser_language,
        "geo.provider.network.url": location_url,
    }
    for key, value in ((VENDOR, vendor), (RENDERER, renderer)):
        if value is None:
            value = previous.get("preferences", {}).get(key, "")
        if not isinstance(value, str) or len(value) > 256 or (value and not value.isprintable()):
            raise ValueError("WebGL names must be printable strings of up to 256 characters")
        prefs[key] = value
    return {"locale": locale, "timezone": timezone, "preferences": prefs}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="mode", required=True)
    config = subcommands.add_parser("prepare")
    config.add_argument("lookup", type=pathlib.Path)
    config.add_argument("locales", type=pathlib.Path)
    config.add_argument("previous", type=pathlib.Path)
    config.add_argument("defaults", type=pathlib.Path)
    config.add_argument("--geojs", action="store_true")
    config.add_argument("--webgl-vendor")
    config.add_argument("--webgl-renderer")
    render = subcommands.add_parser("render")
    render.add_argument("config", type=pathlib.Path)
    args = parser.parse_args()
    try:
        if args.mode == "prepare":
            supported = {fields[0] for fields in map(str.split, args.locales.read_text().splitlines())
                         if len(fields) == 2 and fields[1] == "UTF-8" and ".UTF-8" in fields[0]}
            previous = json.loads(args.previous.read_text()) if args.previous.exists() else {}
            lookup = json.loads(args.lookup.read_text())
            if args.geojs:
                lookup = geojs_lookup(lookup)
            output = prepare(lookup, supported, previous,
                             args.webgl_vendor, args.webgl_renderer, json.loads(args.defaults.read_text()))
            print(json.dumps(output, indent=2))
        else:
            prefs = json.loads(args.config.read_text())["preferences"]
            print("// Managed by ClaudeWeb. Settings are applied by Firefox AutoConfig.")
            for key, value in prefs.items():
                print(f"lockPref({json.dumps(key)}, {json.dumps(value)});")
    except (ImportError, KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(1, f"Firefox environment: {error}\n")


if __name__ == "__main__":
    main()
