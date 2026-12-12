# RTX DHCP Panel (Custom GUI)

[日本語版 README](README.md)

A DHCP management panel that runs inside the **Custom GUI** feature of Yamaha
RT-series routers (RTX1300, RTX840, RTX1220, RTX830, NVR510, NVR700W, …).
View DHCP scopes, leases, reservations (binds) and the ARP table on a single
screen, and add / edit / delete reservations and scopes from the browser,
with input validation, command preview and confirmation.

No external server or CDN is required — the panel is a set of static files
placed on the router itself (RTFS flash or a USB memory stick).

> Status: v0.1. **Verified on an RTX1300 Rev.23.00.19** (display fetching
> and the bind add/delete write path). Other models/firmware are untested.

**Live demo (mock mode, synthetic data):**
<https://sabamao.github.io/rtx-dhcp-panel/?mock=1>

## Screenshots

Main screen (dark theme, Japanese, mock data):

![Main screen (dark, Japanese)](docs/screenshots/main-dark-ja.png)

Reservation edit dialog (with command preview):

![Reservation edit dialog](docs/screenshots/bind-edit-dialog-ja.png)

Light theme, English:

![Main screen (light, English)](docs/screenshots/main-light-en.png)

## Features

- **Scope list + address map**: per-address state (free / leased /
  reserved only / reserved+leased / ARP only / excluded), color-coded,
  shown directly under the scope list. Non-/24 scopes are supported.
- **Lease list**: search by IP / MAC / hostname / vendor, column sorting,
  and one-click "create reservation from this lease".
- **Reservation (bind) editing**: add / edit / delete with validation,
  duplicate checks, exact command preview, and post-apply re-fetch
  verification. All identifier types are supported:
  - ethernet (MAC address)
  - text (string ID, Client-Identifier type 0x00)
  - raw Client-Identifier (hex)
  - ipcp
  - OUI pool (`xx:xx:xx:*` + IP range)
  - no fixed IP (`*`, mainly for bind-only scope allowlists)
- **Scope add / edit / delete**: range, except, gateway, expire, and lease
  type (bind-priority / bind-only / fallback). Redefining a scope wipes its
  leases — the panel warns about this and avoids redefinition for
  lease-type-only changes. The last remaining scope cannot be deleted.
- **ARP list**: addresses present in the ARP table without a DHCP lease
  (statically configured hosts, etc.), with a shortcut to reservation.
- **MAC vendor lookup**: the IEEE MA-L registry is bundled as
  `oui-data.js`; randomized (locally administered) MACs are flagged.
- **Japanese / English UI**, **Light / Dark / Auto theme** (persisted in
  the browser).
- **`save` is manual**: changes apply to running-config; saving to
  non-volatile memory happens only via an explicit button.
- **Mock mode**: append `?mock=1` for a synthetic-data demo without a
  router (writes are never sent).

### Limitations

- DHCP options (dns/domain/…) are display-only (they are removed together
  with their scope on scope deletion).
- No ping / traceroute (not executable from Custom GUI).

## Requirements

- A Yamaha RT-series router with the Custom GUI feature.
  **Only the RTX1300 Rev.23.00.19 is verified.** Watch for model differences:
  - `user attribute` administrator value: `administrator=2` on
    RTX1300 / RTX840, `administrator=on` on other models
  - Anonymous user: not available on RTX1300 / RTX840
- Custom GUI uses HTTP + Basic auth. **HTTPS-capable firmware is
  recommended** (RTX1300 Rev.23.00.20+, RTX840 Rev.23.02.03+).
- Administrator access to the router (management mode).
- About **1 MB** of free RTFS space (the panel is ~990 KB, mostly
  `oui-data.js`) — or a USB memory stick.
- A modern browser (`<dialog>`, `fetch`).

### Files

Place all files in the **same directory** on the router:

| File | Contents |
|---|---|
| `index.html` | Page skeleton |
| `style.css` | Styles |
| `i18n.js` | Japanese/English dictionary |
| `oui-data.js` | MAC vendor (IEEE OUI) data — generated, do not hand-edit |
| `core.js` | Pure logic (parsers, validation, command generation) |
| `app.js` | UI (rendering, dialogs, router communication) |

If `oui-data.js` is missing the panel still works; vendor names just show
as unknown.

## Installation (RTX1300 example)

### 1. Place the files

Two options — pick one:

- **Option A (TFTP)**: store on the router's internal flash (RTFS).
  No USB stick needs to stay plugged in.
- **Option B (USB memory)**: serve directly from a USB stick.
  No transfer step, but the stick must remain inserted.

#### Option A: TFTP to RTFS

Create the directories in management mode:

```
make directory /gui
make directory /gui/dhcpgui
```

TFTP is the reliable transfer method (verified on RTX1300 Rev.23.00.19).
Allow the source host, then transfer each file. `192.168.100.1` below is
the Yamaha factory-default LAN IP — substitute yours if changed.

```
# Router (management mode)
tftp host <source-PC-IP>
```

```
# Source PC
tftp 192.168.100.1 put index.html /gui/dhcpgui/index.html
tftp 192.168.100.1 put style.css /gui/dhcpgui/style.css
tftp 192.168.100.1 put i18n.js /gui/dhcpgui/i18n.js
tftp 192.168.100.1 put oui-data.js /gui/dhcpgui/oui-data.js
tftp 192.168.100.1 put core.js /gui/dhcpgui/core.js
tftp 192.168.100.1 put app.js /gui/dhcpgui/app.js
```

- If an admin password is set, append `/<admin-password>` to each
  destination path.
- Afterwards, close TFTP reception with `tftp host none` on the router.
- SFTP may work but needs `sftpd host` + `connection=sftp`, and writing
  into management-mode-created directories as a normal user can fail with
  Permission denied.

#### Option B: USB memory

1. On a PC, create `gui/dhcpgui/` on the USB stick and copy the 6 files
   into it. Do not use non-ASCII file/folder names (they break in URLs).
2. Insert the stick into the router's USB port.
3. In step 3, use `directory=usb1:/gui/dhcpgui`
   (`sd1:/gui/dhcpgui` for microSD).

Notes:

- Keep the stick inserted while using the panel; removing it only takes
  the panel offline, not the router.
- Format the stick with a router-supported filesystem (e.g. FAT32).
- You can also copy from USB to RTFS
  (`copy usb1:/gui/dhcpgui/index.html /gui/dhcpgui/index.html`, etc.) and
  then use Option A's `directory=/gui/dhcpgui`.

### 2. Create a dedicated user

```
login user dhcpgui <password>
user attribute dhcpgui administrator=2 connection=http
```

- **A user assigned a Custom GUI can no longer use the normal Web GUI.**
  Always create a dedicated user; do not assign it to your admin account.
- Write access needs administrator rights (`administrator=2` on
  RTX1300 / RTX840, `administrator=on` elsewhere). For read-only use,
  set `administrator=1` (or `off`).

### 3. Enable Custom GUI

```
# Option A (RTFS)
httpd custom-gui user dhcpgui directory=/gui/dhcpgui index=index.html
# Option B (USB memory)
httpd custom-gui user dhcpgui directory=usb1:/gui/dhcpgui index=index.html

httpd custom-gui use on
```

### 4. Log in and verify

Open `http://192.168.100.1/` and log in as `dhcpgui`. If scopes, leases
and reservations load, you are done.

Notes:

- The top page routes each login user to `/custom/<username>/`. Admin
  credentials cannot open `/custom/dhcpgui/`, and `dhcpgui` cannot open
  the normal Web GUI.
- **Multiple users cannot be logged in simultaneously from the same IP.**
  Log out of the normal Web GUI first (or wait for the login timer), or
  use another device.
- The first write may show the auth dialog again (admin elevation).
  Re-enter the same username/password; elevation lasts for the login timer.

### 5. Save the configuration

Use the panel's save button or CLI `save`. Without saving, the user and
Custom GUI settings revert on reboot (the files themselves remain).

## Updating

1. Overwrite the changed files (Option A: TFTP again, then
   `tftp host none`; Option B: replace files on the stick and reinsert).
2. Hard-reload the browser (Ctrl+F5) to bypass cache.

No user/httpd setting changes are needed.

## Updating the OUI data

```
# oui.txt: https://standards-oui.ieee.org/oui/oui.txt
python3 tools/build-oui.py oui.txt
```

Then transfer only the regenerated `oui-data.js` to the router.

## Uninstall

```
no httpd custom-gui user dhcpgui
httpd custom-gui use off
no login user dhcpgui
delete /gui/dhcpgui/index.html
delete /gui/dhcpgui/style.css
delete /gui/dhcpgui/i18n.js
delete /gui/dhcpgui/oui-data.js
delete /gui/dhcpgui/core.js
delete /gui/dhcpgui/app.js
save
```

## Security notes

- Custom GUI is HTTP + Basic auth. **Keep it LAN-only; never expose it to
  the internet.** Consider restricting sources with `httpd host`.
- Prefer HTTPS-capable firmware (RTX1300 Rev.23.00.20+,
  RTX840 Rev.23.02.03+) if you use write features.
- This panel does not use `/custom/api` (the session-less REST API, which
  has no CSRF protection). **Do not enable it.**
- Use a strong password for the dedicated user — it has write access.
- RTFS wears with frequent writes; update files only when needed.

## Demo mode

Open `index.html?mock=1` with all files in one folder for a synthetic-data
demo without a router. Write actions stop at command preview.
A hosted demo is available at
<https://sabamao.github.io/rtx-dhcp-panel/?mock=1>.

## Development

- Tests (Node.js required): `node --test tests/app.test.mjs`
  Pure logic in `core.js` is verified against synthetic data; no router
  access.
- See [SPEC.md](SPEC.md) for the detailed specification (Japanese).
- `oui-data.js` is generated — regenerate with `tools/build-oui.py`,
  do not hand-edit.

## License

[MIT License](LICENSE). Free to use, modify and redistribute (keep the
copyright notice). No warranty — this tool changes router configuration,
so use it at your own risk.

The bundled `oui-data.js` is converted from the IEEE Registration
Authority MA-L registry (<https://standards-oui.ieee.org/oui/oui.txt>).
