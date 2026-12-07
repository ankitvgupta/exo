#!/bin/bash
# GitHub sees the step name and exit status, never child output or summaries.
export GITHUB_STEP_SUMMARY=/dev/null
exec bash --noprofile --norc -eo pipefail "$1" >/dev/null 2>&1
