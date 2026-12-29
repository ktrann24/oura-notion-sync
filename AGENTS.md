# Repository Guidelines

## Project Structure
- `src/index.ts` defines the worker and its only capability, the `ouraDailySync` sync.
- `README.md` covers setup, deploys, and refreshing older rows.
- Not in Git: `dist/` build output and `workers.json`, which holds the worker ID.

## Protecting the live database
- Update the existing worker. Never deploy unless `workers.json` contains its ID:
  without the file, `ntn` creates a new worker and a second database.
- Don't rename `ouraDailySync` or change the primary key (`Entry`) casually. The live
  database is linked by that key, and rows are matched by `Entry` (for example, `2/15/26`).
- Schema changes are applied to the live database on deploy and can drop data.
- Pause the sync before deploying, and check `ntn workers databases list` before resuming.
- Never print tokens. Don't run `ntn workers env pull`.

## Sync behavior
- `mode: "incremental"`: rows the sync doesn't return are left alone.
- Each cycle covers today plus 30 days, or `OURA_LOOKBACK_DAYS` if set, in batches of 90 days.
- Missing values must stay blank. Use `numberOrBlank`, never 0.
- Match Oura records on their own `day`, never by position: endpoints disagree on
  whether `end_date` is inclusive.
- Dates and times are in Pacific time.
- A failed Oura request must throw, so existing rows aren't overwritten with blanks.

## Commands
- Node >= 22 and npm >= 10.9.2.
- `npm run check`: type-check only.
- `npm run build`: compile to `dist/`.
- `ntn workers sync trigger ouraDailySync`: run the sync and save to Notion.
- `ntn workers exec ouraDailySync`: test the code without saving.
- `ntn workers deploy`: update the live worker. See the README first.
- The old `npx workers` commands no longer work.

## SDK
- The code uses `@project-ajax/sdk`, which is discontinued but still deploys with `ntn`.
- Its replacement is `@notionhq/workers`. It declares databases separately with
  `worker.database()`, and a database and a sync can't share a key. When migrating, keep
  `ouraDailySync` as the database key and rename the sync.

## Coding Style
- TypeScript with `strict` enabled. Use tabs for indentation.
- Capability keys in lowerCamelCase.

## Testing
- No test runner configured. Validate with `npm run check` and `ntn workers exec`.

## Commits and Pull Requests
- Messages use `feat(scope): ...`, `fix(scope): ...`, and similar.
- PRs should describe the changes and list the commands run.
