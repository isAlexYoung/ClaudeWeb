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


class FirefoxEnvironmentTest(unittest.TestCase):
    def test_ip_location_and_language_are_used_without_changing_graphics_or_site_permissions(self):
        config = ENVIRONMENT.prepare(LOOKUP, LOCALES, {}, None, None)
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
        first = ENVIRONMENT.prepare(LOOKUP, LOCALES, {}, "Mesa/X.org", 'Test "renderer"')
        refreshed = ENVIRONMENT.prepare(LOOKUP, LOCALES, first, None, "")
        self.assertEqual(refreshed["preferences"][ENVIRONMENT.VENDOR], "Mesa/X.org")
        self.assertEqual(refreshed["preferences"][ENVIRONMENT.RENDERER], "")

    def test_incomplete_or_invalid_lookup_is_rejected(self):
        for override in ({"error": True}, {"timezone": "../../etc/passwd"}, {"timezone": "Unknown/Region"},
                         {"latitude": "0"}, {"longitude": 181}, {"country_code": None}, {"languages": "zzz"}):
            with self.subTest(override=override), self.assertRaises(ValueError):
                ENVIRONMENT.prepare({**LOOKUP, **override}, LOCALES, {}, None, None)

    def test_management_command_applies_native_files_and_restores_timezone_on_locale_failure(self):
        source = (HERE / "claudeweb").read_text()
        functions = source[source.index("apply_firefox_environment() ("):source.index("# The signed release pins")]
        for locale_succeeds in (True, False):
            with self.subTest(locale_succeeds=locale_succeeds), tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                browser = root / "browsers/firefox-156.0.1"
                browser.mkdir(parents=True)
                (browser / "firefox").touch(mode=0o755)
                (browser.parent / "firefox").symlink_to(browser)
                share = root / "current/share"
                share.mkdir(parents=True)
                shutil.copy(HERE / "firefox-environment.py", share)
                (root / "etc").mkdir()
                (root / "locale.gen").touch()
                (root / "SUPPORTED").write_text("pt_BR.UTF-8 UTF-8\n")
                (root / "lookup.json").write_text(json.dumps(LOOKUP))
                script = r'''
set -euo pipefail
readonly CURRENT="$1/current" ETC_DIR="$1/etc" BROWSERS_DIR="$1/browsers"
readonly FIREFOX_ENVIRONMENT="$ETC_DIR/firefox-environment.json"
fixture="$1"
locale_success="$2"
need_root() { :; }
die() { printf '%s\n' "$*" >&2; exit 1; }
curl() { cp "$fixture/lookup.json" "${@: -1}"; }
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
                result = subprocess.run(["bash", "-c", script, "test", directory, str(locale_succeeds).lower()],
                                        capture_output=True, text=True)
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


if __name__ == "__main__":
    unittest.main(verbosity=2)
