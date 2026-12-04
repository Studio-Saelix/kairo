# Miotsu push client visual check

The screenshots are component fixtures rendered with synthetic data, not a real Miotsu instance or
the owner's profile. They contain no token, hostname, IP address or local path.

- `task-page-before.png`: the Miotsu task page issue list before K1.
- `task-page-after.png`: the same page with the read-only objectives block and a pushed objective.
- `integration-card-before.png`: the connected Miotsu card before K2.
- `integration-card-after.png`: the same card with the delivery health line.

Fixtures: `miotsu-objective-list.fixture.tsx` and `miotsu-integration-card.fixture.tsx`. Regenerate
with `pnpm fixtures:shot 'task-page/miotsu/miotsu-objective-list:withObjectives' --theme dark`.

The before fixtures render the same presentational surfaces without the new blocks, so the diff shows
only the K1 objectives section and the K2 health line.
