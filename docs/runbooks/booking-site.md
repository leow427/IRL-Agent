# Install and run the booking page

This runbook puts the booking page on a server that the lab already rents, and connects the workstation to it. Staff then book from a phone or any other browser. Section numbers refer to `ARCHITECTURE.md`. The design is in section 10.5, and the decision is D-62.

**State on 2026-12-24:** no public server has the page yet. It stays the plan. For now the page runs on the workstation itself, as `irl-booking-site.exe` on `127.0.0.1:8790`, started by the scheduled task `IRL Booking Page`, and it is meant for the owner's private network only. The key exists, and `booking_site_url` is set. Since that day `tailscale serve` passes `/book` on to port 8790, so the devices in that network can open the page (`docs/results/release-0.6.1-install.md`). Part 4 has not been done yet. Steps 3 to 5 are for the public server. When the page moves there, Step 1 prints the hash of the key that exists, and Step 6 replaces the address.

| Part | When |
|---|---|
| 1. Create the key on the workstation | Once |
| 2. Install the page on the server | Once |
| 3. Connect the workstation | Once |
| 4. Check it | After Part 3, and after each change |
| 5. Update the page | For each new version |
| 6. Replace the key | When the key or the server may be in someone else's hands |
| 7. Turn it off | At any time |

## Before you start

- **The workstation runs release 0.6.0 or a later one** (`docs/runbooks/upgrades.md`, Part 1). An earlier release refuses to start with the new setting in its configuration. For the same reason, remove the setting before going back to an earlier release.
- Staff who want to use a code have a client of release 0.6.0 or later, which has `/browser`. A student ID needs no client.
- The server runs 64-bit Linux on an Intel or AMD processor (`uname -m` prints `x86_64`) with systemd, and a web server such as Caddy or nginx already serves https on it. For an ARM server (`aarch64`), Step 2 has another command.
- Choose the public address. Both kinds work:
  - a name of its own, such as `https://book.example.org`
  - a path under a name that the server already has, such as `https://lab.example.org/book`

  A name of its own is better when other people's pages are on the same name, because a script on one of those pages could act on the booking page for a signed-in person.

| Placeholder | Meaning |
|---|---|
| `<page-url>` | The public address, without a slash at the end |
| `<server>` | The name with which you reach the server over SSH |
| `<config-dir>`, `<secrets-dir>` | The folders of `docs/runbooks/workstation-install.md` |
| `<release>` | The installed release, such as `0.6.0` |
| `<key-hash>` | The 64 characters that Step 1 prints |

**Window A** is a Windows PowerShell window on the workstation, opened with "Run as administrator".

## Part 1: Create the key on the workstation

**Step 1.** Window A.

```powershell
& "C:\Program Files\IRL Agent\releases\<release>\service\irl-setup.exe" booking-site-key --config "<config-dir>\service.config.json"
```

Expected: the path of the new file `booking-site-key` in `<secrets-dir>`, and a line that starts with `IRL_SITE_KEY_SHA256=`. The part after `=` is `<key-hash>`. It is not a secret. The key itself stays in the file and is never copied anywhere.

## Part 2: Install the page on the server

**Step 2. Build the page.** On a computer with this repository, at the commit of the installed release.

```
bun install --frozen-lockfile
bun run --filter @irl/booking-site build
```

For an ARM server, run this in place of the second command:

```
cd booking-site
bun build --compile --target=bun-linux-arm64 --outfile dist/irl-booking-site src/main.ts
cd ..
```

Expected: the file `booking-site/dist/irl-booking-site`. It contains everything that it needs, so the server needs no Bun.

**Step 3. Copy it to the server.**

```
scp booking-site/dist/irl-booking-site <server>:/tmp/
```

Then, on the server:

```
sudo install -o root -g root -m 755 /tmp/irl-booking-site /usr/local/bin/irl-booking-site
```

**Step 4. Create the service.** On the server, write `/etc/systemd/system/irl-booking-site.service` with this content.

```ini
[Unit]
Description=IRL Agent booking page
After=network.target

[Service]
ExecStart=/usr/local/bin/irl-booking-site
Environment=IRL_SITE_URL=<page-url>
Environment=IRL_SITE_KEY_SHA256=<key-hash>
Environment=PORT=8790
Restart=always
RestartSec=2
DynamicUser=yes
ProtectSystem=strict
ProtectHome=yes
PrivateDevices=yes
NoNewPrivileges=yes
CapabilityBoundingSet=
MemoryMax=512M

[Install]
WantedBy=multi-user.target
```

The program writes no file, so it needs no folder and no account of its own. If port 8790 is in use, choose another one here and in Step 5.

```
sudo systemctl daemon-reload
sudo systemctl enable --now irl-booking-site
systemctl status irl-booking-site
```

Expected: `active (running)`, and the line `The booking page of <page-url> listens on 127.0.0.1:8790.` If the program stopped, its last line names the setting that is wrong.

**Step 5. Send the public address to it.** The web server must pass the path on unchanged and add the visitor's address at the end of `X-Forwarded-For`. Both examples do.

Caddy, with a name of its own:

```
book.example.org {
	reverse_proxy 127.0.0.1:8790
}
```

Caddy, with a path, inside the block of the existing name:

```
	@booking path /book /book/*
	handle @booking {
		reverse_proxy 127.0.0.1:8790
	}
```

nginx, inside the `server` block that already serves https. For a name of its own, use `location /`.

```nginx
location ~ ^/book(/|$) {
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Check the web server's configuration and reload it (`caddy validate` or `nginx -t`). Do not open port 8790 in the server's firewall.

Expected: `<page-url>` shows `Book the lab's machine` and a field for a student ID.

## Part 3: Connect the workstation

**Step 6. Add the address to the configuration.** Window A.

```powershell
notepad "<config-dir>\service.config.json"
```

Add this key beside `data_dir`:

```json
"booking_site_url": "<page-url>",
```

**Step 7. Apply it with the installed release.** Window A. The service stops for a moment.

```powershell
& "C:\Program Files\IRL Agent\releases\<release>\service\irl-setup.exe" install-release --config "<config-dir>\service.config.json" --release-dir "C:\Program Files\IRL Agent\releases\<release>"
```

Expected: `Release <release> is installed, and the service irl-agent is running.`

The service needs no firewall rule. It calls the page over https, and the page never calls the service.

## Part 4: Check it

1. Open the address on a phone that is not on the makerspace Wi-Fi, and sign in with your student ID. Expected: today's bookings, with your name at the top. If your account requires a code for new devices, do item 2 first.
2. In a client, type `/browser`. Expected: the address of the page and a code. Sign out on the phone, choose `Use a code instead`, and enter the code.
3. Book a time. Expected: `Booked:` with the day and the times in place of the form, and the same booking under `/book` in the client.
4. Cancel it on the phone.

If the page says that the lab's machine cannot be reached, look for `booking_site` in the newest file of the service's log folder.

| Line in the log | Cause |
|---|---|
| `booking_site.connected` is the last one | The connection works. Load the page again. |
| `booking_site.unreachable` with `status 401` | The server has another hash. Compare `IRL_SITE_KEY_SHA256` with what Step 1 prints when it is run again. |
| `booking_site.unreachable` with `status 404` or `UnexpectedRedirect` | The web server does not pass `<page-url>/workstation` on unchanged, or the address in the configuration differs from the page's. |
| `booking_site.unreachable` with `status 502` | The page is not running. See Step 4. |
| `booking_site.unreachable` with another reason, such as `ECONNREFUSED` | The workstation cannot reach the server, or its certificate is not valid. |
| None | The configuration has no `booking_site_url`, or it was not applied. |

The service tries again every 10 seconds. No alert reports a lost connection.

## Part 5: Update the page

Signing in with a student ID needs release 0.6.2 or later on the workstation, and the page of the same release. A page from before it shows only the field for a code, which then takes a student ID as well.

The page changes only when `booking-site/`, the messages in `shared/src/api/booking-site.ts`, the look that it shares with the managers' dashboard (`service/src/dashboard/assets.ts` and `layout.ts`), or the choices and times that it shares with the client (`plugin/src/view/booking.ts` and `time.ts`) change. When both sides change, install the release on the workstation first. Then repeat Steps 2 and 3, and restart the page.

```
sudo systemctl restart irl-booking-site
```

While the page runs on the workstation, build it with `--target=bun-windows-x64` and `--outfile dist/irl-booking-site.exe`, in the form of the command for an ARM server in Step 2. Then stop the task `IRL Booking Page`, replace the program in `C:\Program Files\IRL Agent Booking`, and start the task again.

A restart signs nobody out. The workstation connects again within about 10 seconds. While the page runs on the workstation, this took about 35 seconds on 2026-12-24, 2026-12-26 and 2026-12-30.

## Part 6: Replace the key

1. Window A: `Remove-Item "<secrets-dir>\booking-site-key"`
2. Repeat Step 1. It prints a new hash.
3. On the server, change `IRL_SITE_KEY_SHA256` in the unit file, then run `sudo systemctl daemon-reload` and `sudo systemctl restart irl-booking-site`.
4. Repeat Step 7, so that the service reads the new key.

**If someone else had control of the server,** do Part 7 first and set the server up again from nothing. Whoever controlled it may hold the sessions and student IDs of people who used the page meanwhile. Each of them types `/browser` and chooses to sign their browsers out before the page is used again. Look through the calendar for bookings that nobody made.

## Part 7: Turn it off

Remove `booking_site_url` from the configuration and repeat Step 7. The service makes no more requests to the page, so nothing on it works, and `/browser` says that the page is not set up. On the server, run `sudo systemctl disable --now irl-booking-site`.

After a restore of the database, every browser is signed out, and people sign in again. The key is not part of a backup. On a new workstation, repeat Part 1 and change the hash on the server.
