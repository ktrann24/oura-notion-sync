import { Worker } from "@project-ajax/sdk";
import * as Builder from "@project-ajax/sdk/builder";
import * as Schema from "@project-ajax/sdk/schema";

const worker = new Worker();
export default worker;

const PACIFIC_TZ = "America/Los_Angeles";

// How many days back each sync cycle refreshes, in addition to today.
// Override with the OURA_LOOKBACK_DAYS secret for a one-time backfill.
const DEFAULT_LOOKBACK_DAYS = 30;

// Days per execute call. Each call makes one request per Oura endpoint.
const BATCH_DAYS = 90;

// Format a Date as YYYY-MM-DD in Pacific time.
// toISOString() returns UTC, which can be a day ahead when running in the evening PT.
function toPacificDateStr(date: Date): string {
	return date.toLocaleDateString("en-CA", { timeZone: PACIFIC_TZ });
}

// Shift a YYYY-MM-DD date by whole days. Works on the calendar date in UTC so
// daylight saving changes can't skip or repeat a day.
function addDays(dateStr: string, days: number): string {
	const date = new Date(`${dateStr}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

function getLookbackDays(): number {
	const raw = process.env.OURA_LOOKBACK_DAYS;
	if (!raw) return DEFAULT_LOOKBACK_DAYS;
	const days = Number(raw);
	if (!Number.isInteger(days) || days < 0) {
		throw new Error(`OURA_LOOKBACK_DAYS must be a whole number of days, got "${raw}"`);
	}
	return days;
}

// Build a number value, leaving the cell blank when there is no data.
// Builder.number(NaN) is the SDK's empty value. Writing 0 instead would drag
// down averages on days the ring wasn't worn.
function numberOrBlank(value: number | null | undefined) {
	return Builder.number(value ?? NaN);
}

// Convert seconds to hours with one decimal, keeping missing values missing.
function toHours(seconds: number | null | undefined): number | null {
	return seconds == null ? null : Math.round((seconds / 3600) * 10) / 10;
}

// Format an ISO timestamp as e.g. "10:32 PM" in Pacific time.
function formatPacificTime(isoTimestamp: string): string {
	return new Date(isoTimestamp).toLocaleTimeString("en-US", {
		hour: "numeric",
		minute: "2-digit",
		hour12: true,
		timeZone: PACIFIC_TZ,
	});
}

// Fetch every record in an Oura API collection between two days (inclusive).
// Throws on a failed response so the sync fails loudly and leaves existing
// Notion entries untouched, instead of upserting blank entries.
// Oura endpoints disagree on whether end_date is inclusive, so this asks for one
// extra day. Callers must match records on their own day, never on position.
async function fetchOura(
	endpoint: string,
	token: string,
	firstDay: string,
	lastDay: string,
): Promise<any[]> {
	const url = new URL(`https://api.ouraring.com/v2/usercollection/${endpoint}`);
	url.searchParams.set("start_date", firstDay);
	url.searchParams.set("end_date", addDays(lastDay, 1));

	const records: any[] = [];
	let nextToken: string | null = null;
	do {
		if (nextToken) url.searchParams.set("next_token", nextToken);
		const response = await fetch(url.toString(), {
			headers: { Authorization: `Bearer ${token}` },
		});
		if (!response.ok) {
			throw new Error(
				`Oura API ${endpoint} request failed: ${response.status} ${response.statusText}`,
			);
		}
		const body: any = await response.json();
		records.push(...(body.data ?? []));
		nextToken = body.next_token ?? null;
	} while (nextToken);
	return records;
}

// Pick the main sleep session for a day: the longest long_sleep, or the longest
// session of any type if there is no long_sleep.
function findMainSession(sessions: any[], day: string): any | undefined {
	const daySessions = sessions.filter((session) => session.day === day);
	const longSleeps = daySessions.filter((session) => session.type === "long_sleep");
	const candidates = longSleeps.length > 0 ? longSleeps : daySessions;
	return candidates.sort(
		(a, b) => (b.total_sleep_duration ?? 0) - (a.total_sleep_duration ?? 0),
	)[0];
}

// Combined Oura Daily Sync - runs twice daily
worker.sync("ouraDailySync", {
	primaryKeyProperty: "Entry",
	mode: "incremental",
	schedule: "12h",
	schema: {
		defaultName: "Oura Daily Stats",
		databaseIcon: Builder.notionIcon("activity"),
		properties: {
			Entry: Schema.title(),
			Date: Schema.date(),
			"Sleep Score": Schema.number(),
			"Readiness Score": Schema.number(),
			"Activity Score": Schema.number(),
			"Total Sleep": Schema.richText(),
			"Total Sleep (Hours)": Schema.number(),
			"Resting Heart Rate": Schema.number(),
			"Bedtime": Schema.richText(),
			"Wake Time": Schema.richText(),
			"Deep Sleep (Hours)": Schema.number(),
			"REM Sleep (Hours)": Schema.number(),
			"Sleep Efficiency": Schema.number(),
			"HRV": Schema.number(),
			"Steps": Schema.number(),
			"Tags": Schema.richText(),
			"Ring Worn": Schema.checkbox(),
		},
	},
	execute: async (state: { currentDayOffset?: number } | undefined, { notion: _notion }) => {
		const token = process.env.OURA_ACCESS_TOKEN;
		if (!token) {
			throw new Error("OURA_ACCESS_TOKEN not set");
		}

		// Work backward from today (offset 0) through the lookback window
		const lookbackDays = getLookbackDays();
		const startOffset = state?.currentDayOffset ?? 0;
		if (startOffset > lookbackDays) {
			return { changes: [], hasMore: false };
		}
		const endOffset = Math.min(lookbackDays, startOffset + BATCH_DAYS - 1);

		const today = toPacificDateStr(new Date());
		const newestDay = addDays(today, -startOffset);
		const oldestDay = addDays(today, -endOffset);

		const dailySleepData = await fetchOura("daily_sleep", token, oldestDay, newestDay);
		// One extra day, because a day's bedtime comes from the next day's session
		const sleepSessions = await fetchOura("sleep", token, oldestDay, addDays(newestDay, 1));
		const readinessData = await fetchOura("daily_readiness", token, oldestDay, newestDay);
		const activityData = await fetchOura("daily_activity", token, oldestDay, newestDay);
		const tagsData = await fetchOura("enhanced_tag", token, oldestDay, newestDay);

		const changes: any[] = [];

		// Process days in this batch (from recent to older)
		for (let dayOffset = startOffset; dayOffset <= endOffset; dayOffset++) {
			const dateStr = addDays(today, -dayOffset);
			const nextDayStr = addDays(dateStr, 1);

			// Format tags: custom tags use custom_name, built-in tags use tag_type_code
			const dayTags = tagsData.filter((tag: any) => tag.start_day === dateStr);
			const tagsList = dayTags.map((tag: any) => {
				let name = "";
				if (tag.tag_type_code === "custom" && tag.custom_name) {
					// Custom tags: use the user-defined name directly
					name = tag.custom_name;
				} else if (tag.tag_type_code) {
					// Built-in Oura tags: clean up the code to a readable name
					name = tag.tag_type_code
						.replace(/^tag_generic_/, "")
						.replace(/_/g, " ")
						.replace(/\b\w/g, (c: string) => c.toUpperCase());
				}
				if (!name) return "";
				// Include time of tag for context
				const timeStr = tag.start_time ? formatPacificTime(tag.start_time) : "";
				const parts = [name];
				if (tag.comment) parts.push(tag.comment);
				if (timeStr) parts.push(timeStr);
				return parts.length > 1 ? `${parts[0]} (${parts.slice(1).join(", ")})` : parts[0];
			}).filter(Boolean);
			const tagsFormatted = tagsList.length > 0 ? tagsList.join(", ") : "";

			// Combine data for this date
			const dailySleep = dailySleepData.find((record: any) => record.day === dateStr);
			const readiness = readinessData.find((record: any) => record.day === dateStr);
			const activity = activityData.find((record: any) => record.day === dateStr);
			const session = findMainSession(sleepSessions, dateStr);
			const totalSleepSeconds: number = session?.total_sleep_duration ?? 0;

			// Bedtime comes from the NEXT day's session (day === nextDayStr),
			// because that session's bedtime_start is when you went to bed tonight.
			const nextSession = findMainSession(
				sleepSessions.filter((s: any) => s.type === "long_sleep"),
				nextDayStr,
			);
			const bedtime = nextSession?.bedtime_start
				? formatPacificTime(nextSession.bedtime_start)
				: null;

			// Format total sleep as "X hrs Y min"
			let totalSleepFormatted = "";
			if (totalSleepSeconds > 0) {
				const hours = Math.floor(totalSleepSeconds / 3600);
				const minutes = Math.floor((totalSleepSeconds % 3600) / 60);
				totalSleepFormatted = `${hours} hrs ${minutes} min`;
			}

			// Determine if ring was worn - if sleep score and readiness score are both 0 or null, ring wasn't worn
			const ringWorn = (dailySleep?.score != null && dailySleep.score > 0) ||
			                 (readiness?.score != null && readiness.score > 0) ||
			                 totalSleepSeconds > 0;

			// Format entry as M/D/YY (e.g., "2/15/26")
			const [yr, mo, dy] = dateStr.split("-");
			const entryLabel = `${Number(mo)}/${Number(dy)}/${yr.slice(-2)}`;

			changes.push({
				type: "upsert" as const,
				key: entryLabel,
				icon: Builder.notionIcon("calendar", "blue"),
				properties: {
					Entry: Builder.title(entryLabel),
					Date: Builder.date(dateStr),
					"Sleep Score": numberOrBlank(dailySleep?.score),
					"Readiness Score": numberOrBlank(readiness?.score),
					"Activity Score": numberOrBlank(activity?.score),
					"Total Sleep": Builder.richText(totalSleepFormatted),
					"Total Sleep (Hours)": numberOrBlank(toHours(totalSleepSeconds || null)),
					"Resting Heart Rate": numberOrBlank(session?.lowest_heart_rate),
					"Bedtime": Builder.richText(bedtime ?? ""),
					"Wake Time": Builder.richText(session?.bedtime_end ? formatPacificTime(session.bedtime_end) : ""),
					"Deep Sleep (Hours)": numberOrBlank(toHours(session?.deep_sleep_duration)),
					"REM Sleep (Hours)": numberOrBlank(toHours(session?.rem_sleep_duration)),
					"Sleep Efficiency": numberOrBlank(session?.efficiency),
					"HRV": numberOrBlank(session?.average_hrv),
					// Oura reports 0 steps for days the ring was off, so treat 0 as no data
					"Steps": numberOrBlank(activity?.steps || null),
					"Tags": Builder.richText(tagsFormatted),
					"Ring Worn": Builder.checkbox(ringWorn),
				},
			});
		}

		// Continue to next batch
		const nextOffset = endOffset + 1;

		return {
			changes,
			hasMore: nextOffset <= lookbackDays,
			nextState: nextOffset <= lookbackDays ? { currentDayOffset: nextOffset } : undefined,
		};
	},
});
