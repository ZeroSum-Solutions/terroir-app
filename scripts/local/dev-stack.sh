#!/usr/bin/env bash
# The inherited all-in-one command reset data on every invocation.
# Candidate bring-up/reset/seed are separate admissions in the foundation runbook.
echo "REFUSING: inherited reset-and-seed bootstrap is disabled. See docs/runbooks/local-stack.md." >&2
exit 1
