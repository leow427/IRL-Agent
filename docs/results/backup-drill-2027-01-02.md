# Backup drill of 2027-01-02

- **Date:** 2027-01-02. All times are in UTC.
- **Release:** 0.8.1, database schema 15.
- **Procedure:** `docs/runbooks/backup-and-restore.md`, Parts 1, 2 and 5. This was the first time that backups were turned on.
- **Result:** Passed. A backup taken from the second machine was decrypted, restored beside the service in use, and served by a second service.

## Backups turned on

| Check | Result |
|---|---|
| Key | Created on the key holder's own computer with age 1.4.0, a post-quantum key. The workstation holds only the public key. |
| Configuration | The `backup` section was added, and `install-release` was run with the installed release over SSH. It ended with `exit 0`, and the service was back after about 10 seconds. Nobody was using the machine. |
| First backup | Written by the service at its start, 10:59, with `irl-keys-<key id>.age` beside it. The new folder belongs to the administrators, and only they, SYSTEM and the service account can enter it. |
| Copies on other machines | `service/tools/fetch-backups.sh` runs every 6 hours on the key holder's computer. Its first run copied both files there and to a second machine, a home server. The SHA-256 values are equal on both machines. |

## The drill

| Step | Result |
|---|---|
| Age of the backup | 3 minutes |
| Source | The copy on the second machine, which holds no key |
| `verify-backup` | `schema 15 (this release 15), integrity ok, audit chain ok` |
| `restore`, into folders of its own | `Database restored.`, with no sentence about the service `irl-agent` |
| A second service on the restored database | `service.started` with port 28787 |
| `/healthz` | `"status":"ok"` |
| `/api/client/me` with an admin's device key from before the backup | The admin's own name and `"role":"admin"` |
| `/api/admin/viewers` | The one viewer, with `"browsers":0` and no link |
| A browser session from before the backup | Not tried, because no browser was signed in. The `0` above is the result (Part 5, step 7). |
| Afterwards | The second service was stopped, its folders and every decrypted file were deleted, and the service in use ran throughout. |

## Not done

- A second copy of the private key, kept offline. Until it exists, the loss of the key holder's computer makes every backup unreadable. The workstation's own database is not affected by that.
- A nightly run. The first one is due after 3:00 AM in the lab's time zone on 2027-01-03.
- A restore on another machine than the workstation (Part 6).
