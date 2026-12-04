# shellcheck shell=bash
# Shared download helper for the reconcile-since-tags scripts. Source it, then call
#   since_fetch <repository-path> <outFile> [maxSecondsPerAttempt]
# e.g. since_fetch com/vaadin/flow-server/maven-metadata.xml meta.xml 60
#
# Maven Central rate-limits by client IP, and GitHub-hosted runners share their IP
# ranges with every other project, so requests to repo1.maven.org from a runner get
# answered with 429 (or 403 once the address is blocked) no matter how few of them
# one job makes. Every path is therefore read from Google's mirror of Central first,
# which serves the same files without that limit, and from Central itself only when
# the mirror does not have it (a release published minutes ago) or is failing.
# SINCE_REPOSITORIES overrides the list (space-separated base URLs, tried in order).
#
# Transient failures (connection errors, timeouts, 429, 403, 5xx) are retried with
# exponential backoff, logging every attempt so a flaky release is visible in the
# job log. Only a 404 from every repository is permanent and is not retried.
# Returns 1 if the file could not be fetched, leaving no output file behind.

SINCE_REPOSITORIES="${SINCE_REPOSITORIES:-https://maven-central.storage-download.googleapis.com/maven2 https://repo1.maven.org/maven2}"
SINCE_FETCH_ATTEMPTS="${SINCE_FETCH_ATTEMPTS:-5}"   # rounds over all repositories, including the first
SINCE_FETCH_DELAY="${SINCE_FETCH_DELAY:-5}"         # seconds before the second round, doubled after each

since_fetch() {
  local path="$1" out="$2" maxtime="${3:-180}" attempt=1 delay="$SINCE_FETCH_DELAY"
  local repo code codes permanent
  while :; do
    codes=""; permanent=1
    for repo in $SINCE_REPOSITORIES; do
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
