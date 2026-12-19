# The places backups are kept, from "pgbackrest info --output=json": the number of each repository, its
# state, and the age in seconds of its last good backup (null without one).
def repositories:
  .[0] as $stanza
  | $stanza.repo[]
  | .key as $key
  | [$stanza.backup[] | select(.database["repo-key"] == $key and (.error | not)) | .timestamp.stop] as $finished
  | {
      key: $key,
      state: (.status.message | gsub("\\s+"; " ")),
      age: (if $finished == [] then null else (now - ($finished | max) | floor) end)
    };
