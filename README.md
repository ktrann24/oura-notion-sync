# Oura to Notion Sync

A [Notion Worker](https://developers.notion.com/workers/get-started/overview) that
copies Oura sleep, readiness, activity, and tag data into the "Oura Daily Stats"
database. It has one sync, `ouraDailySync`, defined in `src/index.ts`.

- Runs every 12 hours and refreshes today plus the last 30 days.
- Keeps one row per date.
- Leaves missing data blank instead of 0, so averages aren't dragged down.
- Never deletes rows.

## Setup on a new computer

You need Node 22+, npm 10.9.2+, and Notion's `ntn` command line tool. The older
`npx workers` commands no longer work: Notion blocks their login.

```shell
npm install --global ntn
npm install
npm run check
ntn login
ntn workers list
```

Create `workers.json` in this folder with the ID of the **existing** worker from
that list. Git ignores this file.

```json
{
  "version": "1",
  "environment": "prod",
  "baseURL": "https://app.notion.com",
  "workspaceId": "<your workspace ID>",
  "workerId": "<existing worker ID>"
}
```

`ntn workers get <worker ID>` shows the workspace ID in its third column.

> **Don't deploy without `workers.json`.** `ntn` creates a new worker if the file
> is missing, which would also create a second database.

The worker needs an `OURA_ACCESS_TOKEN` secret. `ntn workers env list` shows
whether it's set. To add or replace it, use `ntn workers env set`.

## Deploy

Pause the sync first, so nothing is written until you've checked the result:

```shell
ntn workers databases list
ntn workers sync pause ouraDailySync
ntn workers deploy
ntn workers databases list
```

The deploy warns that it may release linked databases. That happens if the code
stops declaring a linked database. Before resuming, make sure the second
`databases list` shows the same database ID as the first:

```shell
ntn workers sync resume ouraDailySync
```

## Run and check the sync

```shell
ntn workers sync trigger ouraDailySync
ntn workers sync status
ntn workers runs list
```

`ntn workers exec ouraDailySync` only tests the code. It doesn't save to Notion.

If Oura returns a 401 or 403, replace `OURA_ACCESS_TOKEN`.

## Refresh older rows

Widen the window temporarily, using the number of days to go back:

```shell
ntn workers env set OURA_LOOKBACK_DAYS=370
ntn workers sync trigger ouraDailySync
ntn workers sync status
ntn workers env unset OURA_LOOKBACK_DAYS
```

Setting the variable can start a real sync right away. Wait until the status shows
the sync has finished before unsetting it, or the refresh stops early.
