# shellcheck shell=bash
# Shared download helper for the reconcile-since-tags scripts. Source it, then call
#   since_fetch <repository-path> <outFile> [maxSecondsPerAttempt]
# e.g. since_fetch com/vaadin/flow-server/maven-metadata.xml meta.xml 60
#
# Maven Central rate-limits by client IP, and GitHub-hosted runners share their IP
# ranges with every other project, so requests to repo1.maven.org from a runner get
# answered with 429 (or 403 once the address is blocked) no matter how few of them
# one job makes. Release files are immutable, so they are read from Google's mirror
# of Central first, which serves the same files without that limit, and from
# Central itself only when the mirror does not have them yet (a release published
# minutes ago) or is failing. maven-metadata.xml is the exception: the mirror
# overwrites it some time after Central does, and an outdated copy would leave the
# newest release out of the index and re-date its API to the target version. It
# is read from Central first -- one small request per artifact -- and from the
# mirror only when Central refuses, so the newest release can then still be missed
# until the mirror catches up.
# SINCE_REPOSITORIES overrides the list (space-separated base URLs, mirror first);
# it is walked in reverse for maven-metadata.xml.

# Transient failures (connection errors, timeouts, 429, 403, 5xx) are retried with
# exponential backoff, logging every attempt so a flaky release is visible in the
# job log. Only a 404 from every repository is permanent and is not retried.
# Returns 1 if the file could not be fetched, leaving no output file behind.

SINCE_REPOSITORIES="${SINCE_REPOSITORIES:-https://maven-central.storage-download.googleapis.com/maven2 https://repo1.maven.org/maven2}"
SINCE_FETCH_ATTEMPTS="${SINCE_FETCH_ATTEMPTS:-5}"   # rounds over all repositories, including the first
SINCE_FETCH_DELAY="${SINCE_FETCH_DELAY:-5}"         # seconds before the second round, doubled after each

since_fetch() {
  local path="$1" out="$2" maxtime="${3:-180}" attempt=1 delay="$SINCE_FETCH_DELAY"
  local repo code codes permanent repos="$SINCE_REPOSITORIES"
  if [[ "$path" == */maven-metadata.xml ]]; then
    repos=""
    for repo in $SINCE_REPOSITORIES; do repos="$repo $repos"; done
  fi
  while :; do
    codes=""; permanent=1
    for repo in $repos; do
      code=$(curl -sS --max-time "$maxtime" -o "$out" -w '%{http_code}' "$repo/$path" 2>/dev/null) || code=000
      if [ "$code" = 200 ]; then return 0; fi
      rm -f "$out"
      [ "$code" = 404 ] || permanent=0
      codes="$codes $repo -> $code"
    done
    if [ "$permanent" = 1 ] || [ "$attempt" -ge "$SINCE_FETCH_ATTEMPTS" ]; then
      echo "[since-fetch] GET $path:$codes (gave up after $attempt attempt(s))" >&2
      return 1
    fi
    echo "[since-fetch] GET $path:$codes, retrying in ${delay}s (attempt $attempt/$SINCE_FETCH_ATTEMPTS)" >&2
    sleep "$delay"; delay=$((delay * 2)); attempt=$((attempt + 1))
  done
}

# since_fetch_metadata <artifact-path> <outFile>
# e.g. since_fetch_metadata com/vaadin/flow-server meta.xml
# Uses $SINCE_METADATA_DIR/<artifactId>.xml when the action already downloaded it
# for the cache key, so the index is built from the same metadata as its key;
# downloads it with since_fetch otherwise.
since_fetch_metadata() {
  local path="$1" out="$2" copy
  copy="${SINCE_METADATA_DIR:-}/${path##*/}.xml"
  if [ -n "${SINCE_METADATA_DIR:-}" ] && [ -s "$copy" ]; then
    cp "$copy" "$out"
  else
    since_fetch "$path/maven-metadata.xml" "$out" 60
  fi
}
