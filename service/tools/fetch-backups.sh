#!/bin/bash
# Copies the encrypted backups from the workstation to this machine, proves that each one can be opened, and passes
# them on to a second machine. For the key holder's own computer: docs/runbooks/backup-and-restore.md, Part 2.
#
#   fetch-backups.sh <workstation> <backup.destination_dir> <private key> <folder here> [<second machine>:<folder>]
#
# A file that the workstation deletes is kept here, so whoever takes over the workstation cannot remove the copies.
set -uo pipefail
source_host=$1 source_dir=$2 key=$3 here=$4 second=${5:-}
umask 077
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
ssh_options=(-o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=4)
stamp="$here/.last-success"
# What went wrong with single files.
bad=""

day() { date -v-"$1"d +%F 2>/dev/null || date -d "$1 days ago" +%F; }
say() { echo "$(date -u +%FT%TZ) $*"; }

# One failed run is normal for a laptop: no network, or the workstation is off. Three days without a good one are not.
fail() {
  set -- "$bad$*"
  say "FAILED: $*"
  if [ -z "$(find "$stamp" -mtime -3 2>/dev/null)" ]; then
    say "No good run for three days."
    osascript -e 'on run a' -e 'display notification (item 1 of a) with title "IRL Agent: no fresh backup"' -e 'end run' "$*" 2>/dev/null
  fi
  exit 1
}

# The whole file is decrypted, because age finds a damaged end only there. Nothing of it is written to the disk.
opens() {
  local text
  case $1 in
    # Its name carries the start of the key's SHA-256, so a false key does not pass.
    *irl-keys-*)
      text=$(age -d -i "$key" "$1" 2>/dev/null) && [[ $text =~ ^[0-9a-f]{64}$ ]] &&
        [[ $1 == *irl-keys-"$(printf "$(sed 's/../\\x&/g' <<<"$text")" | shasum -a 256 | cut -c1-8)".age* ]] ;;
    *) [ "$(age -d -i "$key" "$1" 2>/dev/null | { head -c 15; cat >/dev/null; } && echo " whole")" = "SQLite format 3 whole" ] ;;
  esac
}

# The notice promises that a backup is gone after 10 weeks. The newest one stays, however old it is.
prune() {
  cd "$1" || return 1
  local file newest
  newest=$(ls | grep '^irl-backup-.*\.age$' | sort | tail -1)
  for file in irl-backup-*.age; do
    [ -e "$file" ] && [ "$file" != "$newest" ] && [[ ${file:11:10} < $2 ]] && rm -- "$file"
  done
  return 0
}

mkdir -p "$here" || exit 1
for try in 1 2 3; do
  names=$(ssh "${ssh_options[@]}" "$source_host" "Get-ChildItem -Name -LiteralPath '$source_dir'") && break
  [ "$try" = 3 ] && fail "the workstation did not answer"
  sleep "${FETCH_RETRY_SECONDS:-30}"
done

fetched=0
tomorrow=$(date -v+1d +%F 2>/dev/null || date -d tomorrow +%F)
# The names come from another machine, so only those that the service writes are used.
for name in $(tr -d '\r' <<<"$names" | grep -xE 'irl-(backup-[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}-[0-9a-f]{8}\.db|keys-[0-9a-f]{8})\.age'); do
  # The key file keeps its name when the service encrypts it for other key holders. A date in the future would pass for
  # the newest backup for ever.
  case $name in irl-backup-*) [[ -e $here/$name || ${name:11:10} > $tomorrow ]] && continue ;; esac
  # One bad file must not keep the later backups on the workstation.
  scp -q "${ssh_options[@]}" "$source_host:$source_dir/$name" "$here/$name.partial" || { bad+="$name could not be copied. "; continue; }
  opens "$here/$name.partial" || { rm -f "$here/$name.partial"; bad+="$name cannot be opened with the key. "; continue; }
  # The name carries only the start of the key's SHA-256, which a false key can share. The one stored first stays.
  if [[ $name == irl-keys-* && -e $here/$name ]] && [ "$(age -d -i "$key" "$here/$name")" != "$(age -d -i "$key" "$here/$name.partial")" ]; then
    rm -f "$here/$name.partial"; bad+="$name holds another key than before. "; continue
  fi
  mv "$here/$name.partial" "$here/$name" || fail "$name could not be stored"
  fetched=$((fetched + 1))
done

oldest=$(day 70)
(prune "$here" "$oldest") || fail "old copies could not be removed"
if [ -n "$second" ]; then
  host=${second%%:*} dir=${second#*:}
  ssh "${ssh_options[@]}" "$host" "umask 077; mkdir -p '$dir'" </dev/null || fail "the second machine did not answer"
  rsync -a -e "ssh ${ssh_options[*]}" --include='irl-*.age' --exclude='*' "$here/" "$second/" || fail "the second machine did not take the copies"
  { declare -f prune; echo 'prune "$@"'; } | ssh "${ssh_options[@]}" "$host" "bash -s -- '$dir' '$oldest'" || fail "old copies could not be removed from the second machine"
fi

newest=$(ls "$here" | grep '^irl-backup-.*\.age$' | sort | tail -1)
[[ -n $newest && ! ${newest:11:10} < $(day 2) ]] || fail "the workstation has made no backup for two days (newest: ${newest:-none})"
keys=irl-keys-${newest: -15:8}.age
[ -e "$here/$keys" ] || bad+="$keys, without which the newest backup cannot be restored, is missing. "
[ -z "$bad" ] || fail
touch "$stamp"
say "ok: $fetched new, newest $newest${second:+, also on the second machine}"
