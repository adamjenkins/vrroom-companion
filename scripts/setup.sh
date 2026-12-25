#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright 2026 Adam Jenkins <adam@wisecat.net>
# Sets up the companion stack in one go: asks what it needs, writes .env, the secrets and LiveKit's
# configuration, installs the Quadlet units, and says what to enter in Moodle.
#
# Usage: scripts/setup.sh [options]
#
#   --moodle URL[,URL]  Moodle's address (its wwwroot), several comma-separated (only sites with the same
#                       administrators: they share the secrets). Asked when not given.
#   --ip ADDRESS        The IP address browsers use to reach this host, for voice (LIVEKIT_NODE_IP).
#                       Asked when not given; this host's own address is offered.
#   --compose           Set up for podman compose instead of the Quadlet units (the default).
#   --no-voice          No voice server: rooms without voice chat (LiveKit is not set up or started).
#   --start             Also build the image and start the services. Without it nothing is started.
#   --show              Print the secrets for Moodle. Off by default.
#   --yes               Ask nothing: what is not given as an option is an error.
#
# Run it again at any time: the secrets already in .env are kept, and only the values given here
# change. An existing .env is copied to .env.backup-<date and time> (mode 600) before anything in it
# changes. The script contacts no network service unless --start builds and pulls the images.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ROOT}/.env"
UNIT_DIR="${HOME}/.config/containers/systemd"

MOODLE=''
NODE_IP=''
MODE='quadlet'
VOICE=1
START=0
SHOW=0
YES=0

usage() {
    sed -n '7,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
    printf 'setup: %s\n' "$*" >&2
    exit 1
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --moodle) [[ $# -ge 2 ]] || die "--moodle needs a value"; MOODLE="$2"; shift ;;
        --ip) [[ $# -ge 2 ]] || die "--ip needs a value"; NODE_IP="$2"; shift ;;
        --compose) MODE='compose' ;;
        --no-voice) VOICE=0 ;;
        --start) START=1 ;;
        --show) SHOW=1 ;;
        --yes) YES=1 ;;
        -h|--help) usage; exit 0 ;;
        *) usage >&2; die "unknown option: $1" ;;
    esac
    shift
done

umask 077

# Ask a question with a default; with --yes, or without a terminal, a missing answer is an error.
ask() {
    local question="$1" default="$2" option="$3" answer=''
    if [[ ${YES} -eq 1 || ! -t 0 ]]; then
        [[ -n "${default}" ]] || die "give ${option} (no terminal to ask on)"
        printf '%s' "${default}"
        return
    fi
    if [[ -n "${default}" ]]; then
        read -r -p "${question} [${default}]: " answer
    else
        read -r -p "${question}: " answer
    fi
    printf '%s' "${answer:-${default}}"
}

# Value of KEY in .env (last assignment wins; quotes removed). Parsed, never sourced.
env_get() {
    local key="$1" line value=''
    [[ -f "${ENV_FILE}" ]] || return 0
    while IFS= read -r line || [[ -n "${line}" ]]; do
        line="${line%$'\r'}"
        if [[ "${line}" == "${key}="* ]]; then
            value="${line#*=}"
        fi
    done < "${ENV_FILE}"
    if [[ ${#value} -ge 2 ]]; then
        if [[ "${value:0:1}" == '"' && "${value: -1}" == '"' ]] || [[ "${value:0:1}" == "'" && "${value: -1}" == "'" ]]; then
            value="${value:1:${#value}-2}"
        fi
    fi
    printf '%s' "${value}"
}

# Set KEY=VALUE in .env: replaces every "KEY=" line, or appends one (through a temporary file, mode 600).
env_set() {
    local key="$1" value="$2" tmp
    tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
    KEY="${key}" VALUE="${value}" awk '
        BEGIN { key = ENVIRON["KEY"]; value = ENVIRON["VALUE"]; done = 0 }
        index($0, key "=") == 1 { print key "=" value; done = 1; next }
        { print }
        END { if (!done) print key "=" value }
    ' "${ENV_FILE}" > "${tmp}"
    chmod 600 "${tmp}"
    mv -f "${tmp}" "${ENV_FILE}"
}

# The origin of an http(s) address: scheme://host[:port], as browsers send it.
origin_of() {
    local url="$1"
    [[ "${url}" =~ ^(https?)://([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(:[0-9]{1,5})?(/[^?#[:space:]]*)?$ ]] || return 1
    printf '%s://%s%s' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}"
}

# 1. Moodle's address(es).
if [[ -z "${MOODLE}" ]]; then
    MOODLE="$(ask "Moodle's address (its wwwroot, several comma-separated)" "$(env_get VRROOM_SYNC_ISSUERS | sed 's#^https://moodle.example.org$##')" --moodle)"
fi
ISSUERS=''
ORIGINS=''
IFS=',' read -r -a sites <<< "${MOODLE}"
for site in "${sites[@]}"; do
    site="$(printf '%s' "${site}" | tr -d '[:space:]')"
    site="${site%/}"
    [[ -n "${site}" ]] || continue
    origin="$(origin_of "${site}")" || die "not an http(s) address: ${site}"
    [[ "${site}" == https://* ]] || printf 'setup: warning: %s is not HTTPS; browsers allow voice and VR only on HTTPS pages.\n' "${site}" >&2
    ISSUERS="${ISSUERS:+${ISSUERS},}${site}"
    case ",${ORIGINS}," in
        *",${origin},"*) ;;
        *) ORIGINS="${ORIGINS:+${ORIGINS},}${origin}" ;;
    esac
done
[[ -n "${ISSUERS}" ]] || die "Moodle's address is needed (--moodle)"
if [[ "${ISSUERS}" == *,* ]]; then
    printf 'setup: warning: sites on one stack share its secrets, so an administrator of one can act as anyone in the live rooms of the others. Only sites with the same administrators may share a stack; give others a stack each.\n' >&2
fi

# 2. The address browsers use for voice.
if [[ ${VOICE} -eq 1 && -z "${NODE_IP}" ]]; then
    current="$(env_get LIVEKIT_NODE_IP)"
    if [[ -z "${current}" ]] && command -v ip >/dev/null 2>&1; then
        # A route lookup only: nothing is sent.
        current="$(ip -4 route get 192.0.2.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)"
    fi
    NODE_IP="$(ask "IP address browsers use to reach this host (behind NAT: the public one)" "${current}" --ip)"
fi

# 3. .env: a copy of the old one first, then the secrets and the answers.
if [[ -f "${ENV_FILE}" ]]; then
    BACKUP="${ENV_FILE}.backup-$(date +%Y%m%d-%H%M%S)"
    cp -p "${ENV_FILE}" "${BACKUP}"
    chmod 600 "${BACKUP}"
    printf 'Copied the existing .env to %s.\n' "$(basename "${BACKUP}")"
fi
"${ROOT}/scripts/gen-secrets.sh"
env_set VRROOM_SYNC_ISSUERS "${ISSUERS}"
env_set VRROOM_SYNC_ORIGINS "${ORIGINS}"
if [[ ${VOICE} -eq 1 ]]; then
    env_set LIVEKIT_NODE_IP "${NODE_IP}"
    [[ -n "$(env_get LIVEKIT_API_URL)" ]] || env_set LIVEKIT_API_URL 'http://127.0.0.1:7880'
else
    env_set LIVEKIT_API_URL ''
fi
printf 'Wrote .env: VRROOM_SYNC_ISSUERS=%s, VRROOM_SYNC_ORIGINS=%s%s.\n' "${ISSUERS}" "${ORIGINS}" \
    "$([[ ${VOICE} -eq 1 ]] && printf ', LIVEKIT_NODE_IP=%s' "${NODE_IP}" || printf ', voice off')"

# 4. Secrets, LiveKit's configuration and the units for the chosen way of running.
VERSION="$(sed -n 's/^ *"version": *"\([0-9.]*\)".*/\1/p' "${ROOT}/sync/package.json" | head -n 1)"
LIVEKIT_IMAGE="$(sed -n 's/^Image=//p' "${ROOT}/quadlet/vrroom-livekit.container")"
if [[ "${MODE}" == 'quadlet' ]]; then
    command -v podman >/dev/null 2>&1 || die "podman is not installed (or use --compose with Docker)"
    "${ROOT}/scripts/gen-secrets.sh" --podman-secrets
    mkdir -p "${UNIT_DIR}"
    cp "${ROOT}/quadlet/vrroom-sync.container" "${UNIT_DIR}/"
    units='vrroom-sync'
    if [[ ${VOICE} -eq 1 ]]; then
        "${ROOT}/scripts/render-livekit-config.sh" --quadlet
        cp "${ROOT}/quadlet/vrroom-livekit.container" "${UNIT_DIR}/"
        units='vrroom-sync vrroom-livekit'
    fi
    printf 'Installed the units in %s.\n' "${UNIT_DIR}"
elif [[ ${VOICE} -eq 1 ]]; then
    "${ROOT}/scripts/render-livekit-config.sh"
fi

# 5. Start, only when asked.
if [[ ${START} -eq 1 ]]; then
    if [[ "${MODE}" == 'quadlet' ]]; then
        podman build -t "localhost/vrroom-sync:${VERSION}" "${ROOT}/sync"
        [[ ${VOICE} -eq 0 ]] || podman pull "${LIVEKIT_IMAGE}"
        systemctl --user daemon-reload
        # shellcheck disable=SC2086
        systemctl --user restart ${units}
        # shellcheck disable=SC2016 # "$USER" is printed for the reader to type.
        printf 'Started: %s. Keep them running after you log out: loginctl enable-linger "$USER"\n' "${units}"
    else
        if [[ ${VOICE} -eq 1 ]]; then
            (cd "${ROOT}" && podman compose up -d --build)
        else
            (cd "${ROOT}" && podman compose up -d --build vrroom-sync)
        fi
    fi
fi

# 6. What comes next.
LISTEN="$(env_get VRROOM_SYNC_LISTEN)"
UDP_START="$(env_get LIVEKIT_UDP_START)"
UDP_END="$(env_get LIVEKIT_UDP_END)"
printf '\nNext:\n'
if [[ ${START} -eq 0 ]]; then
    if [[ "${MODE}" == 'quadlet' ]]; then
        printf '  - Start: scripts/setup.sh again with --start, or:\n'
        printf '      podman build -t localhost/vrroom-sync:%s sync\n' "${VERSION}"
        [[ ${VOICE} -eq 0 ]] || printf '      podman pull %s\n' "${LIVEKIT_IMAGE}"
        printf '      systemctl --user daemon-reload && systemctl --user start %s\n' "${units}"
    else
        printf '  - Start: podman compose up -d --build%s\n' "$([[ ${VOICE} -eq 1 ]] || printf ' vrroom-sync')"
    fi
fi
printf '  - Check: curl -s http://%s/healthz\n' "${LISTEN:-127.0.0.1:8090}"
printf '  - Reverse proxy with HTTPS in front of %s (/sync, /healthz, /v1/)%s: proxy/nginx.conf.example or\n' \
    "${LISTEN:-127.0.0.1:8090}" "$([[ ${VOICE} -eq 1 ]] && printf ' and of LiveKit on 127.0.0.1:7880')"
printf '    proxy/apache.conf.example.\n'
if [[ ${VOICE} -eq 1 ]]; then
    printf '  - Firewall: open 443/tcp, 7881/tcp and %s-%s/udp to the browsers.\n' "${UDP_START}" "${UDP_END}"
fi
printf '  - In Moodle (Site administration > Plugins > Activity modules > VR room > Companion service):\n'
printf '    "Companion address" (https://<your proxy host>), "Shared secret"%s;\n' \
    "$([[ ${VOICE} -eq 1 ]] && printf ', "LiveKit address" (wss://<LiveKit proxy host>), "LiveKit API key" and "LiveKit API secret"')"
printf '    then run its connection test.\n'
if [[ ${SHOW} -eq 1 ]]; then
    printf '\n  Shared secret:  %s\n' "$(env_get VRROOM_SYNC_SECRET)"
    if [[ ${VOICE} -eq 1 ]]; then
        printf '  LiveKit key:    %s\n  LiveKit secret: %s\n' "$(env_get LIVEKIT_API_KEY)" "$(env_get LIVEKIT_API_SECRET)"
    fi
else
    printf '    The secrets are in .env; add --show to print them here.\n'
fi
