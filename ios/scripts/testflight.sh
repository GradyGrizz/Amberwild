#!/usr/bin/env bash
set -euo pipefail

action=${1:-}
if [[ "$action" != verify && "$action" != upload ]]; then
  echo "Usage: bash ios/scripts/testflight.sh verify|upload" >&2
  exit 2
fi

cd "$(dirname "$0")/../.."

sdk_version="$(xcrun --sdk iphoneos --show-sdk-version)"
sdk_major=${sdk_version%%.*}
if [[ ! "$sdk_major" =~ ^[0-9]+$ ]] || (( sdk_major < 27 )); then
  echo "Select Xcode 27 or later. The iPhoneOS SDK is $sdk_version, but this release requires iOS SDK 27 or later." >&2
  exit 2
fi

if [[ "$action" == upload ]]; then
  if [[ "${GITHUB_EVENT_NAME:-}" != workflow_dispatch || "${GITHUB_REF:-}" != refs/heads/main ]]; then
    echo "Start an upload manually from the main branch in GitHub Actions." >&2
    exit 2
  fi
  : "${APPLE_TEAM_ID:?Add the APPLE_TEAM_ID secret in GitHub Actions.}"
  : "${ASC_KEY_ID:?Add the ASC_KEY_ID secret in GitHub Actions.}"
  : "${ASC_ISSUER_ID:?Add the ASC_ISSUER_ID secret in GitHub Actions.}"
  : "${ASC_PRIVATE_KEY:?Add the ASC_PRIVATE_KEY secret in GitHub Actions.}"
  if [[ ! "$APPLE_TEAM_ID" =~ ^[A-Z0-9]+$ || ! "$ASC_KEY_ID" =~ ^[A-Z0-9]{10}$ ||
        ! "$ASC_ISSUER_ID" =~ ^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$ ||
        "$ASC_PRIVATE_KEY" != *"-----BEGIN PRIVATE KEY-----"* ||
        "$ASC_PRIVATE_KEY" != *"-----END PRIVATE KEY-----"* ]]; then
    echo "Check the Team ID, team API Key ID, Issuer ID, and the full contents of the .p8 file." >&2
    exit 2
  fi
fi

room_host=${PIONEERS_ROOM_HOST:-}
if [[ -n "$room_host" && ! "$room_host" =~ ^[a-zA-Z0-9.-]+$ ]]; then
  echo "PIONEERS_ROOM_HOST must contain only the server hostname." >&2
  exit 2
fi

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/pioneers-testflight.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT

if [[ "$action" == upload ]]; then
  key="$work/AuthKey_${ASC_KEY_ID}.p8"
  (umask 077; printf '%s\n' "$ASC_PRIVATE_KEY" > "$key")
  unset ASC_PRIVATE_KEY
fi

# Keep numbers increasing across runs and give each rerun its own build number.
build_number="$((2 + ${GITHUB_RUN_NUMBER:-1})).${GITHUB_RUN_ATTEMPT:-1}"
archive="$work/Pioneers.xcarchive"
settings=("CURRENT_PROJECT_VERSION=$build_number")
if [[ -n "$room_host" ]]; then
  settings+=("PIONEERS_ROOM_HOST=$room_host")
fi
if [[ "$action" == upload ]]; then
  settings+=("DEVELOPMENT_TEAM=$APPLE_TEAM_ID")
fi

# Sign for distribution during export. This avoids a development profile and
# registered device requirement when archiving the first TestFlight build.
xcodebuild archive \
  -project ios/Pioneers.xcodeproj \
  -scheme Pioneers \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$archive" \
  -derivedDataPath "$work/DerivedData" \
  CODE_SIGNING_ALLOWED=NO "${settings[@]}"

app="$archive/Products/Applications/Pioneers.app"
for asset in index.html app.css evermere.webp pioneers-icon.png resource-sheet.png terrain-sheet.webp port-sailboat.webp development-sheet.webp sounds/*.mp3 survey/*.png; do
  cmp "$asset" "$app/Web/$asset"
done
test -s "$app/NativeBridge.js"
test -s "$app/PrivacyInfo.xcprivacy"
archive_sdk="$(/usr/libexec/PlistBuddy -c 'Print DTSDKName' "$app/Info.plist")"
if [[ "$archive_sdk" != "iphoneos$sdk_version" ]]; then
  echo "Expected archive SDK iphoneos$sdk_version, found $archive_sdk." >&2
  exit 1
fi
build_number_in_archive="$(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "$app/Info.plist")"
if [[ "$build_number_in_archive" != "$build_number" ]]; then
  echo "The archived app has an unexpected build number." >&2
  exit 1
fi
echo "Verified iPhone and iPad archive for build $build_number with iOS SDK $sdk_version."
if [[ -n "$room_host" ]]; then
  archive_room_host="$(/usr/libexec/PlistBuddy -c 'Print PioneersRoomHost' "$app/Info.plist")"
  if [[ "$archive_room_host" != "$room_host" ]]; then
    echo "The archived app has an unexpected online room host." >&2
    exit 1
  fi
  echo "Verified the archived app is connected to the room server."
fi

if [[ "$action" == verify ]]; then
  exit 0
fi

python3 - "$work/ExportOptions.plist" "$APPLE_TEAM_ID" <<'PY'
import plistlib
import sys

with open(sys.argv[1], "wb") as file:
    plistlib.dump({
        "method": "app-store-connect",
        "destination": "upload",
        "signingStyle": "automatic",
        "teamID": sys.argv[2],
        "manageAppVersionAndBuildNumber": False,
        "testFlightInternalTestingOnly": False,
    }, file)
PY

xcodebuild -exportArchive \
  -archivePath "$archive" \
  -exportPath "$work/export" \
  -exportOptionsPlist "$work/ExportOptions.plist" \
  -allowProvisioningUpdates \
  -authenticationKeyPath "$key" \
  -authenticationKeyID "$ASC_KEY_ID" \
  -authenticationKeyIssuerID "$ASC_ISSUER_ID"

echo "Build $build_number uploaded. Apple processes it in App Store Connect before it appears in TestFlight."
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  printf 'build_number=%s\n' "$build_number" >> "$GITHUB_OUTPUT"
fi
