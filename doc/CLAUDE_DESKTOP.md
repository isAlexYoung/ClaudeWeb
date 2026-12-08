# ClaudeDesktop

Open and manage ClaudeDesktop from the same ClaudeWeb page as your projects.
ClaudeDesktop uses its own sign-in; signing in to Claude CLI does not sign in
to the desktop application.

## Use

Once ClaudeDesktop is installed, turn on **Show ClaudeDesktop** in **Settings → Appearance**.
The setting starts off on new and upgraded installations. The asterisk immediately
before Terminal then opens ClaudeDesktop in a fixed window.
Hover text is “打开ClaudeDesktop” in Simplified Chinese. Its title bar offers:

- Fullscreen, with a restore control; Escape leaves native fullscreen.
- Minimize: hide the window while retaining the same app and picture connection.
- Close: end the private application/display processes and reclaim regenerable
  caches and runtime files. Login data, preferences and encrypted keyrings stay.

An orange dot appears on the ClaudeDesktop, terminal or browser icon while its
live window is hidden. Clicking the icon restores that session. Closing a tool
removes its dot. Closing ClaudeDesktop does not close the independent browser.

## Installation

ClaudeDesktop is optional. To install the official signed APT package along with
ClaudeWeb, pass `--desktop` to the one-line installer:

```sh
curl -fsSL https://raw.githubusercontent.com/isAlexYoung/ClaudeWeb/main/install.sh | sudo bash -s -- --desktop
```

To download and install ClaudeDesktop on an existing ClaudeWeb server, run:

```sh
sudo claudeweb download-claudedesktop
```

The installer verifies the official signing key before adding the APT
repository and creates missing APT configuration directories. It supports the
same Debian and Ubuntu amd64 systems listed in the project README.

On Ubuntu 24.04 and 26.04, ClaudeWeb manages Firefox's AppArmor policy at
`/etc/apparmor.d/claudeweb-firefox` and Chromium's at
`/etc/apparmor.d/claudeweb-graphical`. The official ClaudeDesktop package
manages its own profile. Installation and repair reload the needed policy.

## Profile and cleanup

The app runs as the existing ordinary service user, on its own private X display
and D-Bus session. VNC is a private Unix socket, forwarded through ClaudeWeb's
authenticated WebSocket gateway; no public VNC port is opened. The Electron
sandbox remains enabled. No new resource quotas are applied.

Paths below are relative to the service user's home:

| Path | Retention |
| --- | --- |
| `.config/claudeweb-desktop/Claude` | Persistent Desktop profile |
| `.config/claudeweb-desktop/data/keyrings` | Persistent encrypted keyrings |
| `.config/claudeweb-desktop/.keyring-secret` | Private unlocking secret (0600), never logged |
| `.cache/claudeweb-desktop-runtime` | Removed after close |
| `.cache/claudeweb-desktop-cache` | Removed after close |
| `Claude/{Cache,Code Cache,GPUCache,DawnCache,GrShaderCache,ShaderCache}` under the profile | Removed after close |

Cleanup first terminates only the session's saved process groups, waits for them
to exit and then removes the listed files. It refuses unsafe profile ancestors
such as symbolic links. It does not wipe the profile, remove unrelated files,
or globally kill processes by their names. Persistent login data still consumes
disk space and inodes; closing does not reset all inode usage to zero.
Closing during startup also cancels the pending window lookup. Normal server
shutdown follows the same cleanup path for both graphical tools.

[Back to ClaudeWeb](../README.md)
