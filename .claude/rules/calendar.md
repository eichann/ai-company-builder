---
paths:
  - "shared/core/calendar.ts"
  - "shared/types/calendar.ts"
  - "server/src/ports/calendar.ts"
  - "server/src/services/calendar.ts"
  - "server/src/services/google-calendar.ts"
  - "server/src/routes/calendar.ts"
  - "server/tests/integration/calendar.test.ts"
  - "server/tests/unit/google-calendar.test.ts"
  - "client/shared/calendar.ts"
  - "client/electron/features/calendar/**"
  - "client/tests/calendar-upcoming-tool.test.ts"
  - "client/src/features/tasks/api.ts"
  - "client/tests/calendar-today.test.ts"
---

# 「今日の予定」 (stage 2 S7a)

The task list shows the member's meetings of today next to their tasks. The server reads the
member's **own** calendar now, with **their own** permission, and keeps nothing (owner: 予定は
やることにしない — read and show, no copy on the server). Today the reader is Google (the
予定と議事録を読む grant of milestone 4, `google-connector.md`), reached through the core role
「予定を読む」 (`connector-roles.md` "Role providers": `roleProviders.calendar`; no usable
connector → `stopped`), so everything Google-specific stays in one module.

「今日の予定」 belongs to the feature 会議と議事録 (owner decision 2026-11-07, `records.md` "Features on and
off"): the app reads and shows it only while that feature is on — above the task list, or above the
small list 「確かめること」 when the list is off (`tasks-ui.md`). The route itself stays (the member's own
calendar, read now, nothing kept).

The same reader also answers **the next days** for とまり's tool (N10 of the とまり design, U3;
"The next days" below): the member's own calendar, at most 14 company days, read now, nothing kept.

**Writing**: the same role's `write` puts one kind of event on the member's own calendar — a meeting time her own reply
settled (`inbox.md` "A meeting time settled by her reply"; `CalendarWriter`, `createGoogleCalendarWriter`), never
anything else, never inviting anyone (`google-connector.md` "Putting a meeting time on her calendar").

## Layers

- `shared/core/calendar.ts`: the neutral event shape `CalendarEvent` (id, title, start / end ISO
  UTC, `allDay`, `online`, `attendeeCount`, `hasExternalAttendees`), `CalendarTodayReason`,
  `dayWindow(nowMs, timeZone)` (the day's date and [from, to) through `Intl`),
  `daysWindow(nowMs, timeZone, days)` (today and the next days: first / last date, [from, to)),
  `CALENDAR_UPCOMING_MAX_DAYS = 14`, and
  `DEFAULT_COMPANY_TIME_ZONE = 'Asia/Tokyo'`. There is no company time-zone setting yet; the
  composition passes `timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE`, the one place a setting
  would plug in.
- `server/src/ports/calendar.ts` `CalendarReader.eventsBetween(companyId, userId, fromMs, toMs, timeZone)` →
  `{ ok: true, events }` (`CalendarReadEvent` = the neutral shape + `markedPrivate`, which the
  service decides on and never answers as is) or `{ ok: false, reason }`; never throws for a
  provider failure.
- `server/src/services/google-calendar.ts` (the Google implementation; the only file to replace
  for the role): `GET /calendar/v3/calendars/primary/events` (`timeMin` / `timeMax` = the day,
  `singleEvents`, `orderBy=startTime`, ≤ 4 pages of 250) through `googleClient.request` with
  scope `calendar.events.readonly`, so every Google switch applies from the next call. Only
  `primary` is ever asked: nothing can name another person's calendar. Event rules
  (`calendarEventOf`): cancelled, declined by the member (`self` + `declined`) and
  `workingLocation` events are dropped; an all-day event is kept as `allDay` spanning its own
  days as the company's midnights (`timeZone`), cut to the window (for today: exactly the day);
  `markedPrivate` = visibility `private` / `confidential` (`isPrivateEventVisibility`, the minutes' rule); `online` = a `hangoutLink`, a `video` entry point, or a Meet / Zoom / Teams / Webex
  link in the place; `attendeeCount` = people invited (resources such as rooms not counted; the
  organizer counted when there is a guest list); `hasExternalAttendees` = an address outside the
  company's Google domain (`isExternalAddress`, the G3 client's `domain`). Google's refusals →
  reasons (`calendarReasonOf`): no / ended grant, scope missing, token refused, Google 401/403 →
  `not-connected`; not configured, off, vault off, operator stop, not a member, a real secret in
  practice mode → `stopped`; anything else → `unavailable`.
- `server/src/services/calendar.ts` `today(member)`: the company's day, the reader, events sorted
  (all-day first, then start, then end). A reader that cannot read → `ok` with `events: []` and
  the reason; a thrown error → `unavailable`.
- Route `GET /api/companies/:companyId/me/calendar/today` (`routes/calendar.ts`): any member
  (non-member 404, signed out 401), `Cache-Control: no-store`. Answer `CalendarToday`
  (`shared/types/calendar.ts`): `{ date: 'YYYY-MM-DD', timeZone, events, reason: null |
  'not-connected' | 'stopped' | 'unavailable' }` — always 200 for a member.

## The next days (とまり's N10, U3)

`GET /api/companies/:companyId/me/calendar/upcoming?days=N` (`routes/calendar.ts` →
`services/calendar.ts` `upcoming(member, rawDays)`), for とまり's tool on the PC ("とまり's tool" below). Same guard, same reader, same reasons, `no-store`, always 200 for a member with a
valid `days`.

- **Only the member's own calendar**: the member from the session, the reader asked for that
  member alone (`primary`); nothing in the query names a person or a calendar (other parameters
  are ignored).
- **At most 14 company days**: `days` absent = 14; an integer 1…14 (`CALENDAR_UPCOMING_MAX_DAYS`)
  is used; anything else (15, 0, `1.5`, empty, text) → 400 `days must be an integer from 1 to 14`
  before any read. The window is today's midnight (company time) to the midnight after the last day.
- **A private event answers its time only**: `title: ''`, `private: true` (start, end, all-day,
  online, count and flag kept, so とまり knows the time is taken) — the line the minutes draw
  (a private meeting is never read into ACB's AI). 「今日の予定」 is unchanged (the member's own screen).
- Answer `CalendarUpcoming` (`shared/types/calendar.ts`): `{ firstDate, lastDate (inclusive), days,
  timeZone, events: CalendarUpcomingEvent[] (by start; all-day first at the same start), reason }`.
- Limits as for today: ≤ 4 pages of 250 events from Google (1 000 in 14 days; beyond is not read).
- **とまり's tool reads this route, never `/me/calendar/today`**: today's answer keeps a private
  event's title for the member's own screen, so handing it to an AI would pass that title on.
- All-day events (both routes): taken as the company's days. A Google calendar in another time zone
  than the company's may return an all-day event of the day before or after; it is dropped, where
  「今日の予定」 once showed it across today.

### とまり's tool (`calendar_upcoming`, U3)

`client/electron/features/calendar/tool.ts` (`calendarUpcomingProvider`), handed to とまり's turn only (`main.ts` →
`features/tomari/turn.ts` `reads`; an ordinary consultation never gets it). It reads with the member's **session**
(`createCalendarApi().upcoming`, the route above — never `/me/calendar/today`), not the turn's record token.
Because the session is read at each call, the tool is bound to the account signed in when the turn's tools were made
(`account: session.userId`): a sign-in changed since, or nobody signed in, reads nothing.

- Input `{ days? }` only, strict: 1…14 (default 14), anything else or any other key (a person, a calendar) refused
  before a request. The server holds the cap too.
- Answer for the AI: `read: true`, the dates, the company time zone and each event's start / end in company time
  (`YYYY-MM-DD HH:mm`; all-day: its first and last day), all-day, online, count and outside flag; the title as an
  outside value. A `private` event gives its time only — a title a server sent anyway is dropped. At most 200 events
  (`more` counts the rest). A reason, a refusal, a malformed answer or no server → `read: false` and fixed words (no
  server text, no service named: 「設定の「仕事の道具をつなぐ」で予定を読む許可を」 for `not-connected`).
- Nothing kept; logged: the status only. Not gated on the feature 会議と議事録 (the route is not either).
- Test: `client/tests/calendar-upcoming-tool.test.ts` (the own route with the session, never today's; a changed sign-in reads nothing; > 14 days and a
  person / calendar key refused with no request; a private title dropped; reasons / refusals / offline say nothing of
  the server; no title logged — mutation-checked).

## What is never kept or answered

Nothing about the events is stored (no table, no cache) or logged (no titles, no attendees); the
one Google client records its usual AI-action-log line (`calendar.events.list`, no content).
Attendee addresses and names never leave `google-calendar.ts`: the answer has a count and a flag.

## The app

- Main: `client/electron/features/calendar/ipc.ts` `calendar:today(companyId)` with the session
  (which stays in main) → the server's `CalendarToday` as is (`isCalendarToday` checks the shape;
  a malformed answer is a failure), or `{ success: false, offline, error }` with a sentence from
  the status only (`calendarErrorText`, `client/shared/calendar.ts`), never the server's text.
  Logged: the status only. Main registers it through `CalendarTodayReads`
  (`services/calendar-today-reads.ts`): the task list and 「確かめること」 asking at the same moment
  share one request; nothing is kept after it. The read after a Google permission change asks
  `calendar:today(companyId, { fresh: true })` (never answered by a read begun before the change).
- Renderer: `client/src/features/tasks/api.ts` `getCalendarToday(companyId, reads)` (port
  `CalendarReads = ElectronPort<'getCalendarToday'>`), for the task list (S7b): today's meetings mixed into it (`tasks-ui.md`); read again at once when the app sees the
  member's Google permission change (`src/shared/lib/googlePermission.ts`).

## Tests

`server/tests/integration/calendar.test.ts` against the fake Google (practice redirect): the
member's own meetings with times, title, online, count and the outside flag, no address in the
answer, `no-store`; a colleague's meeting never shows and a member without a permission gets
`not-connected` although colleagues have one (no Google call); the company's day (00:30 Tokyo is
still the previous UTC day); a non-member 404, the same person in another company without Google
→ `stopped`, no Google call; Google off → `stopped`, Google failing → `unavailable`, both 200 and
empty; 「許可をやめる」 → `not-connected`; no title in any table or log line. Mutation-checked:
another member's id passed to the reader, a UTC day, a refusal instead of the empty list, a
logged title, the missing `no-store`, the membership check, the outside flag.
The next days (same file, mutation-checked: the cap raised, the window a day longer, the private
title kept, another member's id, a logged title, the missing `no-store`): the member's own events
of 14 days with the private one's title empty and Google asked for no instant past the 14th day;
`days` 15 / 30 / 0 / -1 / 1.5 / text / empty → 400 with no Google call, `days=3` reads three days;
a colleague's events never show, query parameters naming someone are ignored, a member without a
permission gets `not-connected` (no Google call); 404 / 401 / `stopped` in another company;
Google failing → `unavailable`; no title in any table or log line.
`server/tests/unit/google-calendar.test.ts`: cancelled / declined / working-location / outside
the day dropped; all-day, rooms not counted, a video link in the place; over several days an
all-day event spans its own days cut to the window; visibility private / confidential marked.
`client/tests/calendar-today.test.ts`: the member's own route with the session, the answer handed
on as is (a reason too), refusals / malformed / offline as status-built sentences. Permission
matrix rows (`MEMBERS`) for today and the next days.
