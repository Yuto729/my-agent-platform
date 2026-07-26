#!/usr/bin/env bash
set -euo pipefail

TZ="${ARG_TIMEZONE:-UTC}" date "+%Y-%m-%d %H:%M:%S %Z"
