#!/usr/bin/env python3
"""Check the native Firefox preferences generated from VPS IP lookup data."""

import base64
import importlib.util
import json
import pathlib
import shlex
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch


HERE = pathlib.Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("firefox_environment", HERE / "firefox-environment.py")
ENVIRONMENT = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ENVIRONMENT)

LOOKUP = {
    "country_code": "BR",
    "languages": "pt,es,en",
    "timezone": "America/Sao_Paulo",
    "latitude": -23.5505,
    "longitude": -46.6333,
}
LOCALES = {"pt_BR.UTF-8", "pt_PT.UTF-8", "en_US.UTF-8"}
DEFAULTS = json.loads((HERE / "firefox-defaults.json").read_text())


class FirefoxEnvironmentTest(unittest.TestCase):
    def test_ip_location_and_language_are_used_without_changing_graphics_or_site_permissions(self):
        config = ENVIRONMENT.prepare(LOOKUP, LOCALES, {}, None, None, DEFAULTS)
        self.assertEqual(config["locale"], "pt_BR.UTF-8")
        self.assertEqual(config["timezone"], "America/Sao_Paulo")
        prefs = config["preferences"]
        self.assertEqual(prefs["intl.accept_languages"], "pt-BR")
        self.assertFalse(prefs["media.peerconnection.enabled"])
        self.assertFalse(prefs["geo.provider.use_geoclue"])
        self.assertFalse(prefs["geo.provider.network.scan"])
        prefix, data = prefs["geo.provider.network.url"].split(",", 1)
        self.assertEqual(prefix, "data:application/json;base64")
        self.assertEqual(json.loads(base64.b64decode(data)), {
            "location": {"lat": -23.5505, "lng": -46.6333},
            "accuracy": 100_000,
        })
        self.assertEqual(prefs[ENVIRONMENT.VENDOR], "")
        self.assertEqual(prefs[ENVIRONMENT.RENDERER], "")
        self.assertNotIn("permissions.default.geo", prefs)
        self.assertFalse(any(key.startswith(("gfx.", "canvas.", "dom.webaudio.")) for key in prefs))

    def test_webgl_vendor_and_renderer_persist_and_can_be_cleared_independently(self):
        first = ENVIRONMENT.prepare(LOOKUP, LOCALES, {}, "Mesa/X.org", 'Test "renderer"', DEFAULTS)
        refreshed = ENVIRONMENT.prepare(LOOKUP, LOCALES, first, None, "", DEFAULTS)
        self.assertEqual(refreshed["preferences"][ENVIRONMENT.VENDOR], "Mesa/X.org")
        self.assertEqual(refreshed["preferences"][ENVIRONMENT.RENDERER], "")

    def test_incomplete_or_invalid_lookup_is_rejected(self):
        for override in ({"error": True}, {"timezone": "../../etc/passwd"}, {"timezone": "Unknown/Region"},
                         {"latitude": "0"}, {"longitude": 181}, {"country_code": None}, {"languages": "zzz"}):
            with self.subTest(override=override), self.assertRaises(ValueError):
                ENVIRONMENT.prepare({**LOOKUP, **override}, LOCALES, {}, None, None, DEFAULTS)

    def test_backup_ip_lookup_uses_territory_languages_and_string_coordinates(self):
        from types import SimpleNamespace

        babel = SimpleNamespace(languages=SimpleNamespace(get_territory_language_info=lambda country: {
            "en": {"population_percent": 95},
            "pt": {"population_percent": 90, "official_status": "official"},
        }))
        with patch.dict("sys.modules", {"babel": babel, "babel.languages": babel.languages}):
            lookup = ENVIRONMENT.geojs_lookup({
                "country_code": "BR", "timezone": "America/Sao_Paulo",
                "latitude": "-23.5505", "longitude": "-46.6333",
            })
        self.assertEqual(lookup["languages"], "pt,en")
        self.assertEqual(lookup["latitude"], -23.5505)
        self.assertEqual(ENVIRONMENT.prepare(lookup, LOCALES, {}, None, None, DEFAULTS)["locale"], "pt_BR.UTF-8")

    def test_management_command_applies_native_files_and_restores_timezone_on_locale_failure(self):
        source = (HERE / "claudeweb").read_text()
        functions = source[source.index("apply_firefox_environment() ("):source.index("# The signed release pins")]
        for locale_succeeds, use_backup in ((True, False), (False, False), (True, True)):
            with self.subTest(locale_succeeds=locale_succeeds, use_backup=use_backup), tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                browser = root / "browsers/firefox-156.0.1"
                browser.mkdir(parents=True)
                (browser / "firefox").touch(mode=0o755)
                (browser.parent / "firefox").symlink_to(browser)
                share = root / "current/share"
                share.mkdir(parents=True)
                shutil.copy(HERE / "firefox-environment.py", share)
                shutil.copy(HERE / "firefox-defaults.json", share)
                (root / "etc").mkdir()
                (root / "locale.gen").touch()
                (root / "SUPPORTED").write_text("pt_BR.UTF-8 UTF-8\n")
                (root / "lookup.json").write_text(json.dumps(LOOKUP))
                (root / "geojs.json").write_text(json.dumps({**LOOKUP, "latitude": "-23.5505", "longitude": "-46.6333"}))
                (root / "babel").mkdir()
                (root / "babel/__init__.py").touch()
                (root / "babel/languages.py").write_text(
                    'def get_territory_language_info(country):\n'
                    '    return {"pt": {"official_status": "official", "population_percent": 95}}\n'
                )
                script = r'''
set -euo pipefail
readonly CURRENT="$1/current" ETC_DIR="$1/etc" BROWSERS_DIR="$1/browsers"
readonly FIREFOX_ENVIRONMENT="$ETC_DIR/firefox-environment.json"
fixture="$1"
locale_success="$2"
use_backup="$3"
export PYTHONPATH="$fixture"
need_root() { :; }
die() { printf '%s\n' "$*" >&2; exit 1; }
curl() {
  case "${@: -3:1}" in
    https://ipapi.co/json/)
      [[ $use_backup == false ]] || return 22
      cp "$fixture/lookup.json" "${@: -1}" ;;
    https://get.geojs.io/v1/ip/geo.json) cp "$fixture/geojs.json" "${@: -1}" ;;
    *) return 1 ;;
  esac
}
localedef() { printf 'localedef %s\n' "$*" >> "$fixture/operations"; }
timedatectl() {
  if [[ $1 == show ]]; then printf 'UTC\n'
  else printf 'timezone %s\n' "$2" >> "$fixture/operations"; fi
}
update-locale() {
  printf 'locale %s\n' "$1" >> "$fixture/operations"
  [[ $locale_success == true ]]
}
'''
                script += functions.replace("/usr/share/i18n/SUPPORTED", shlex.quote(str(root / "SUPPORTED"))) \
                    .replace("/etc/locale.gen", shlex.quote(str(root / "locale.gen")))
                script += 'cmd_configure_firefox --webgl-vendor="Fixture vendor"\n'
                result = subprocess.run(["bash", "-c", script, "test", directory, str(locale_succeeds).lower(),
                                         str(use_backup).lower()], capture_output=True, text=True)
                self.assertEqual("Trying the backup IP location service" in result.stderr, use_backup, result.stderr)
                operations = (root / "operations").read_text().splitlines()
                self.assertEqual(operations[:3], [
                    "localedef -i pt_BR -f UTF-8 pt_BR.UTF-8",
                    "timezone America/Sao_Paulo",
                    "locale LANG=pt_BR.UTF-8",
                ])
                if locale_succeeds:
                    self.assertEqual(result.returncode, 0, result.stderr)
                    config = json.loads((root / "etc/firefox-environment.json").read_text())
                    self.assertEqual(config["preferences"][ENVIRONMENT.VENDOR], "Fixture vendor")
                    cfg = (browser / "claudeweb-environment.cfg").read_text()
                    self.assertIn('lockPref("media.peerconnection.enabled", false);', cfg)
                    self.assertIn('lockPref("webgl.override-unmasked-vendor", "Fixture vendor");', cfg)
                    self.assertTrue((browser / "defaults/pref/claudeweb-environment.js").is_file())
                else:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(operations[-1], "timezone UTC")
                    self.assertFalse((browser / "claudeweb-environment.cfg").exists())

    def test_only_enrolled_installations_apply_new_default_revisions(self):
        source = (HERE / "claudeweb").read_text()
        command = source[source.index("apply_firefox_environment() ("):source.index("# The signed release pins")]
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / "current/share").mkdir(parents=True)
            (root / "current/bin").mkdir()
            shutil.copy(HERE / "firefox-environment.py", root / "current/share")
            browser = root / "browsers/firefox-156.0.1"
            browser.mkdir(parents=True)
            (browser / "firefox").touch(mode=0o755)
            (browser.parent / "firefox").symlink_to(browser)
            packaged = root / "current/share/firefox-defaults.json"
            packaged.write_text(json.dumps(DEFAULTS))
            provision = root / "current/bin/claudeweb"
            provision.write_text('#!/usr/bin/env bash\nprintf "%s\n" "$1" >> "$SYNC_LOG"\n[[ ! -f $SYNC_LOG.fail ]]\n')
            provision.chmod(0o755)
            script = r'''
set -euo pipefail
readonly CURRENT="$1/current" ETC_DIR="$1"
readonly FIREFOX_DEFAULTS_MANAGED="$ETC_DIR/firefox-defaults-managed"
readonly FIREFOX_DEFAULTS="$ETC_DIR/firefox-defaults.json"
readonly FIREFOX_ENVIRONMENT="$ETC_DIR/firefox-environment.json"
readonly BROWSERS_DIR="$ETC_DIR/browsers"
export SYNC_LOG="$ETC_DIR/sync.log"
need_root() { :; }
'''
            script += command + "\ncmd_sync_firefox_defaults\n"

            def sync():
                return subprocess.run(["bash", "-c", script, "test", directory], capture_output=True, text=True)

            applied = root / "firefox-defaults.json"
            log = root / "sync.log"
            # Upgrading an older installation must never enroll it or alter its defaults.
            self.assertEqual(sync().returncode, 0)
            self.assertFalse(log.exists())
            self.assertFalse(applied.exists())

            (root / "firefox-defaults-managed").write_text("2.4.8\n")
            old_defaults = {key: value for key, value in DEFAULTS.items() if key != "setupRevision"}
            applied.write_text(json.dumps(old_defaults))
            self.assertNotEqual(applied.read_bytes(), packaged.read_bytes())
            self.assertEqual(sync().returncode, 0)
            self.assertEqual(json.loads(applied.read_text()), DEFAULTS)
            self.assertFalse(log.exists())

            applied.unlink()
            self.assertEqual(sync().returncode, 0)
            self.assertEqual(json.loads(applied.read_text()), DEFAULTS)
            self.assertEqual(sync().returncode, 0)
            self.assertEqual(log.read_text().splitlines(), ["configure-firefox"])

            tab_change = {**DEFAULTS, "freshTabs": False}
            packaged.write_text(json.dumps(tab_change))
            self.assertEqual(sync().returncode, 0)
            self.assertEqual(json.loads(applied.read_text()), tab_change)
            self.assertEqual(log.read_text().splitlines(), ["configure-firefox"])

            # A preference-only update cannot rerun the IP lookup or touch the
            # VPS language, time zone, previously selected GPU name or location.
            environment_file = root / "firefox-environment.json"
            environment = ENVIRONMENT.prepare(LOOKUP, LOCALES, {}, "Existing vendor", None, DEFAULTS)
            environment_file.write_text(json.dumps(environment))
            prefs_change = {**tab_change, "preferences": {**DEFAULTS["preferences"], "media.peerconnection.enabled": True}}
            packaged.write_text(json.dumps(prefs_change))
            self.assertEqual(sync().returncode, 0)
            refreshed = json.loads(environment_file.read_text())
            self.assertEqual(refreshed, {**environment, "preferences": {
                **environment["preferences"], "media.peerconnection.enabled": True,
            }})
            self.assertEqual(log.read_text().splitlines(), ["configure-firefox"])

            updated = {**prefs_change, "regionRevision": 2}
            packaged.write_text(json.dumps(updated))
            fail = root / "sync.log.fail"
            fail.touch()
            self.assertNotEqual(sync().returncode, 0)
            self.assertEqual(json.loads(applied.read_text()), prefs_change)
            fail.unlink()
            self.assertEqual(sync().returncode, 0)
            self.assertEqual(json.loads(applied.read_text()), updated)
            self.assertEqual(log.read_text().splitlines(), ["configure-firefox"] * 3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
