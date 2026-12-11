# Archived inherited workflows

These seven YAML files retain the imported workflow bytes. GitHub does not
execute workflows from this directory. They contain historical legacy targets,
schedules, provider operations and deployment assumptions; they must remain
inactive. Contract tests read the backup, preview-health and Playwright files
here to preserve their safety checks without reactivating them.

The sole candidate workflow is `.github/workflows/rebuild-source.yml`.
Its contract test verifies this archive's SHA-256 values and the active
workflow's source-only boundaries. Moving a file back into `.github/workflows`
requires a new explicit review of its targets and permissions.
